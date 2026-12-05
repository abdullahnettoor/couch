import vm from "node:vm";
import { describe, expect, test } from "vite-plus/test";
import { html5SeekScript, html5SetSpeedScript, html5SetTrackScript } from "./html5-controls.ts";
import { PAGE_MEDIA_FUNCTION } from "./page-media.ts";

class FakeTextTrack {
  kind: string;
  id: string;
  label: string;
  language: string;
  mode: string;
  constructor(over: Partial<FakeTextTrack>) {
    this.kind = over.kind ?? "subtitles";
    this.id = over.id ?? "";
    this.label = over.label ?? "";
    this.language = over.language ?? "";
    this.mode = over.mode ?? "disabled";
  }
}

class FakeVideo {
  tagName = "VIDEO";
  readyState = 4;
  duration = 600;
  currentTime = 10;
  paused = false;
  ended = false;
  playbackRate = 1;
  textTracks: FakeTextTrack[] = [];
  audioTracks: Array<{ id: string; enabled: boolean }> = [];
  constructor(over: Partial<FakeVideo> = {}) {
    Object.assign(this, over);
  }
  getBoundingClientRect() {
    return { width: 1280, height: 720 };
  }
  pause() {
    this.paused = true;
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
}

function page(video: FakeVideo) {
  const sandbox: any = {
    innerWidth: 1280,
    innerHeight: 720,
    document: { querySelectorAll: (sel: string) => (sel === "video" ? [video] : []) },
    navigator: {},
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(`(${PAGE_MEDIA_FUNCTION})()`, context);
  return { run: (script: string) => vm.runInContext(script, context) };
}

describe("generic HTML5 <video> controls", () => {
  test("seek sets currentTime, clamped inside the video", () => {
    const v = new FakeVideo();
    const p = page(v);
    expect(p.run(html5SeekScript(120))).toBe(true);
    expect(v.currentTime).toBe(120);
    p.run(html5SeekScript(99999));
    expect(v.currentTime).toBe(600);
    p.run(html5SeekScript(-5));
    expect(v.currentTime).toBe(0);
  });

  test("a frame with no video does nothing", () => {
    const p = page(new FakeVideo());
    // empty document
    const sandbox: any = {
      innerWidth: 1,
      innerHeight: 1,
      document: { querySelectorAll: () => [] },
      navigator: {},
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    expect(vm.runInContext(html5SeekScript(10), ctx)).toBe(false);
    expect(p.run(html5SeekScript(10))).toBe(true);
  });

  test("speed sets playbackRate", () => {
    const v = new FakeVideo();
    page(v).run(html5SetSpeedScript(1.5));
    expect(v.playbackRate).toBe(1.5);
    page(v).run(html5SetSpeedScript(0));
    expect(v.playbackRate).toBe(1); // invalid -> 1
  });

  test("textTracks: choose a subtitle, then Off", () => {
    const v = new FakeVideo({
      textTracks: [
        new FakeTextTrack({ id: "en", label: "English", kind: "subtitles" }),
        new FakeTextTrack({ id: "es", label: "Spanish", kind: "captions" }),
        new FakeTextTrack({ id: "x", kind: "chapters" }),
      ],
    });
    const p = page(v);
    p.run(html5SetTrackScript("subtitles", "en"));
    expect(v.textTracks[0]!.mode).toBe("showing");
    expect(v.textTracks[1]!.mode).toBe("disabled");
    expect(v.textTracks[2]!.mode).toBe("disabled"); // not a subtitle kind
    p.run(html5SetTrackScript("subtitles", "off"));
    expect(v.textTracks[0]!.mode).toBe("disabled");
    expect(v.textTracks[1]!.mode).toBe("disabled");
  });

  test("a track with no id is named by language or position", () => {
    const v = new FakeVideo({
      textTracks: [new FakeTextTrack({ id: "", language: "fr", kind: "subtitles" })],
    });
    page(v).run(html5SetTrackScript("subtitles", "fr"));
    expect(v.textTracks[0]!.mode).toBe("showing");
  });
});
