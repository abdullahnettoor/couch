import vm from "node:vm";
import { describe, expect, test } from "vite-plus/test";
import {
  composeReport,
  playbackProbe,
  sameReport,
  skipTarget,
  type PlaybackReport,
} from "./playback.ts";

interface FakeVideo {
  currentTime: number;
  duration: number;
  paused: boolean;
  ended?: boolean;
  readyState?: number;
  width: number;
  height: number;
}

function video(over: Partial<FakeVideo> = {}): FakeVideo {
  return {
    currentTime: 12.4,
    duration: 3600,
    paused: false,
    readyState: 4,
    width: 1280,
    height: 720,
    ...over,
  };
}

function probe(
  videos: FakeVideo[],
  mediaSession?: unknown,
  tracks?: string,
  active?: string,
  artwork?: string,
): Promise<PlaybackReport | undefined> {
  const sandbox: any = {
    innerWidth: 1280,
    innerHeight: 720,
    document: {
      querySelectorAll: (sel: string) => (sel === "video" ? videos.map(asElement) : []),
    },
    navigator: { mediaSession },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  return vm.runInContext(playbackProbe({ tracks, active, artwork }), sandbox);
}

const asElement = (v: FakeVideo) => ({
  ...v,
  getBoundingClientRect: () => ({ width: v.width, height: v.height }),
});

describe("the shared playback script", () => {
  test("reports the playing video's position, length and paused state", async () => {
    expect(await probe([video()])).toEqual({ position: 12, duration: 3600, paused: false });
  });

  test("reports a paused video too, so the phone can resume it", async () => {
    expect(await probe([video({ paused: true, currentTime: 90 })])).toMatchObject({
      position: 90,
      paused: true,
    });
  });

  test("reports nothing without a video, or one that has not loaded or has no length", async () => {
    expect(await probe([])).toBeUndefined();
    expect(await probe([video({ readyState: 0 })])).toBeUndefined();
    expect(await probe([video({ duration: NaN })])).toBeUndefined();
    expect(await probe([video({ duration: Infinity })])).toBeUndefined();
  });

  test("marks a video that has ended but is still on the page", async () => {
    expect(await probe([video({ ended: true, currentTime: 3600 })])).toMatchObject({
      position: 3600,
      ended: true,
    });
    expect(await probe([video()])).not.toHaveProperty("ended");
  });

  test("ignores a small preview and picks the large playing video", async () => {
    const small = video({ width: 200, height: 100, currentTime: 3 });
    const big = video({ currentTime: 700 });
    expect(await probe([small, big])).toMatchObject({ position: 700 });
    expect(await probe([small])).toBeUndefined();
  });

  test("takes the title and the largest artwork from the media session", async () => {
    const report = await probe([video()], {
      metadata: {
        title: "Episode 4",
        artwork: [
          { src: "https://img.example/small.jpg", sizes: "96x96" },
          { src: "https://img.example/big.jpg", sizes: "512x512" },
          { src: "data:image/png;base64,AAAA", sizes: "1024x1024" },
        ],
      },
    });
    expect(report).toMatchObject({ title: "Episode 4", artwork: "https://img.example/big.jpg" });
  });

  test("adds the adapter's track lists, and drops them when the adapter fails", async () => {
    const tracks = `({ subtitles: [{ id: "en", label: "English", on: true }], audio: [] })`;
    expect(await probe([video()], undefined, tracks)).toMatchObject({
      tracks: { subtitles: [{ id: "en", label: "English", on: true }], audio: [] },
    });
    const broken = await probe([video()], undefined, `(function(){ throw new Error("gone") })()`);
    expect(broken).toEqual({ position: 12, duration: 3600, paused: false });
  });
});

describe("the adapter's gate", () => {
  test("a false gate reports nothing even with a big playing video; a true gate changes nothing", async () => {
    expect(await probe([video()], undefined, undefined, "false")).toBeUndefined();
    expect(await probe([video()], undefined, undefined, "true")).toMatchObject({ position: 12 });
  });
});

describe("sameReport", () => {
  const a: PlaybackReport = { position: 5, duration: 100, paused: false, title: "x" };
  test("is true for equal reports and false for any change", () => {
    expect(sameReport(a, { ...a })).toBe(true);
    expect(sameReport(a, { ...a, position: 6 })).toBe(false);
    expect(sameReport(a, { ...a, paused: true })).toBe(false);
    expect(sameReport(a, undefined)).toBe(false);
    expect(sameReport(undefined, undefined)).toBe(true);
  });
});

describe("composeReport", () => {
  const found = { position: 5, duration: 60, paused: false };
  const lists = { subtitles: [{ id: "off", label: "Off", on: true }], audio: [] };

  test("a seeking adapter makes the bar live and adds the pickers", () => {
    expect(composeReport(found, lists, true)).toEqual({ ...found, canSeek: true, tracks: lists });
  });

  test("the adapter saying its seek control is missing leaves the bar read-only", () => {
    const r = composeReport(found, { ...lists, canSeek: false }, true)!;
    expect(r.canSeek).toBeUndefined();
    expect(r.tracks).toEqual(lists);
  });

  test("no adapter seek: read-only; nothing playing: nothing", () => {
    expect(composeReport(found, undefined, false)).toEqual(found);
    expect(composeReport(undefined, lists, true)).toBeUndefined();
  });
});

describe("an adapter's artwork", () => {
  test("fills in when the media session names none, and loses to it when it does", async () => {
    const own = `"https://img.example/own.jpg"`;
    const none = await probe([video()], undefined, undefined, undefined, own);
    expect(none?.artwork).toBe("https://img.example/own.jpg");
    const meta = {
      metadata: { title: "T", artwork: [{ src: "https://img.example/page.jpg", sizes: "9x9" }] },
    };
    expect((await probe([video()], meta, undefined, undefined, own))?.artwork).toBe(
      "https://img.example/page.jpg",
    );
    expect(
      (await probe([video()], undefined, undefined, undefined, `null`))?.artwork,
    ).toBeUndefined();
    expect(
      (await probe([video()], undefined, undefined, undefined, `(() => { throw 1; })()`))?.position,
    ).toBe(12);
  });
});

describe("artwork", () => {
  const found = { position: 5, duration: 60, paused: false };
  const hosts = ["ytimg.com"];
  const art = (artwork: string) => composeReport({ ...found, artwork }, undefined, false, hosts);
  test("from the App's own image hosts it is kept", () => {
    expect(art("https://i.ytimg.com/vi/abc/maxres.jpg")?.artwork).toBe(
      "https://i.ytimg.com/vi/abc/maxres.jpg",
    );
  });
  test("from anywhere else it is dropped from the report", () => {
    for (const u of [
      "https://tracker.example/pixel.png",
      "https://ytimg.com.evil.example/a.jpg",
      "https://evilytimg.com/a.jpg",
      "http://i.ytimg.com/a.jpg",
      "data:image/png;base64,AAAA",
      "not a url",
    ])
      expect(art(u)).toEqual(found);
  });
  test("an App that names no hosts gets none", () => {
    expect(
      composeReport({ ...found, artwork: "https://i.ytimg.com/a.jpg" }, undefined, false),
    ).toEqual(found);
  });
});

describe("skipTarget", () => {
  const at = (position: number, duration = 600): PlaybackReport => ({
    position,
    duration,
    paused: false,
  });
  test("is the reported position moved by the skip", () => {
    expect(skipTarget(at(100), 10)).toBe(110);
    expect(skipTarget(at(100), -10)).toBe(90);
  });
  test("stays inside the video", () => {
    expect(skipTarget(at(4), -10)).toBe(0);
    expect(skipTarget(at(595), 10)).toBe(600);
  });
  test("is nothing without a report", () => {
    expect(skipTarget(undefined, 10)).toBeUndefined();
  });
});

describe("a plain HTML5 <video> (no playback adapter)", () => {
  function rich(over: Record<string, unknown> = {}) {
    const video: any = {
      currentTime: 5,
      duration: 600,
      paused: false,
      readyState: 4,
      width: 1280,
      height: 720,
      playbackRate: 1,
      textTracks: [],
      getBoundingClientRect: () => ({ width: 1280, height: 720 }),
      ...over,
    };
    const sandbox: any = {
      innerWidth: 1280,
      innerHeight: 720,
      document: {
        querySelectorAll: (sel: string) => (sel === "video" ? [video] : []),
        querySelector: () => null,
      },
      navigator: {},
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return vm.runInContext(playbackProbe({ generic: true }), sandbox) as Promise<any>;
  }

  test("reports speed, speeds, canSeek and textTracks subtitles", async () => {
    const r = await rich({
      playbackRate: 1.5,
      textTracks: [
        { kind: "subtitles", id: "en", label: "English", language: "en", mode: "showing" },
        { kind: "captions", id: "c", label: "CC", mode: "disabled" },
        { kind: "chapters", id: "ch", label: "Chapters", mode: "showing" },
      ],
    });
    expect(r.speed).toBe(1.5);
    expect(r.speeds).toEqual([0.5, 0.75, 1, 1.25, 1.5, 2]);
    expect(r.canSeek).toBe(true);
    expect(r.tracks).toEqual({
      subtitles: [
        { id: "en", label: "English", on: true, lang: "en" },
        { id: "c", label: "CC", on: false },
      ],
      audio: [],
      canSeek: true,
    });
  });
});

describe("outer-page title/artwork fallback when navigator.mediaSession is empty", () => {
  function page(over: { document?: any; mediaSession?: any } = {}) {
    const sandbox: any = {
      innerWidth: 1280,
      innerHeight: 720,
      document: {
        title: "",
        querySelectorAll: (sel: string) =>
          sel === "video"
            ? [
                {
                  currentTime: 5,
                  duration: 600,
                  paused: false,
                  readyState: 4,
                  width: 1280,
                  height: 720,
                  getBoundingClientRect: () => ({ width: 1280, height: 720 }),
                },
              ]
            : [],
        querySelector: () => null,
        ...over.document,
      },
      navigator: { mediaSession: over.mediaSession },
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return vm.runInContext(playbackProbe(), sandbox) as Promise<any>;
  }

  test("h1 first", async () => {
    const r = await page({
      document: {
        querySelector: (sel: string) => (sel === "h1" ? { textContent: "  The Show  " } : null),
      },
    });
    expect(r.title).toBe("The Show");
  });

  test("then og:title", async () => {
    const r = await page({
      document: {
        querySelector: (sel: string) => (sel.includes("og:title") ? { content: "OG Title" } : null),
      },
    });
    expect(r.title).toBe("OG Title");
  });

  test("then <title>", async () => {
    const r = await page({ document: { title: "Document Title" } });
    expect(r.title).toBe("Document Title");
  });

  test("artwork from og:image", async () => {
    const r = await page({
      document: {
        querySelector: (sel: string) =>
          sel.includes("og:image") ? { content: "/img/cover.jpg" } : null,
      },
    });
    expect(r.artwork).toBe("/img/cover.jpg");
  });

  test("a non-empty mediaSession wins", async () => {
    const r = await page({
      mediaSession: {
        metadata: {
          title: "Session",
          artwork: [{ src: "https://img.example/a.jpg", sizes: "512x512" }],
        },
      },
      document: { title: "Document Title" },
    });
    expect(r.title).toBe("Session");
    expect(r.artwork).toBe("https://img.example/a.jpg");
  });
});
