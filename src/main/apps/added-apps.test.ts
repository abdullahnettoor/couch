import { describe, expect, test } from "vite-plus/test";
import { FakeClock, FakeYouTube } from "../ports/fakes.ts";
import { AddedWebApp } from "./added-web-app.ts";
import {
  ADDED_APP_KIND,
  addedAppEntry,
  addedAppId,
  addedAppPartition,
  addedWebAppDescription,
  hostLabel,
  normalizeAddedWebAppUrl,
  readAddedWebApps,
  writeAddedWebApps,
  type AddedWebAppRecord,
} from "./added-apps.ts";
import { MemoryStore } from "../ports/store.ts";
import { ContinueApps } from "../core/continue-apps.ts";
import { siteConfigFromProbe } from "../ports/site-probe.ts";

const record: AddedWebAppRecord = {
  id: "streaming-example-com",
  kind: ADDED_APP_KIND,
  label: "streaming.example.com",
  url: "https://streaming.example.com/watch",
};

describe("Continue watching for an Added Web App", () => {
  const origin = new URL(record.url).origin;
  const desc = addedWebAppDescription(record);

  test("a watch address distinct from home is a resume address (t= time dropped)", () => {
    expect(desc.resume!(`${origin}/watch/episode-1`, 0)).toBe(`${origin}/watch/episode-1`);
    expect(desc.resume!(`${origin}/watch/episode-1?t=30`, 30)).toBe(`${origin}/watch/episode-1`);
    expect(desc.resume!(`${origin}/watch/episode-1?v=1`, 0)).toBe(`${origin}/watch/episode-1?v=1`);
  });

  test("the App's home URL is not a watch address", () => {
    expect(desc.resume!(record.url, 0)).toBeUndefined();
    expect(desc.resume!(`${origin}${new URL(record.url).pathname}`, 0)).toBeUndefined();
  });

  test("another origin, non-https, or a non-URL is not", () => {
    expect(desc.resume!("https://evil.example/watch/1", 0)).toBeUndefined();
    expect(desc.resume!(`http://${new URL(origin).host}/watch/1`, 0)).toBeUndefined();
    expect(desc.resume!("not a url", 0)).toBeUndefined();
  });

  test("records Continue watching for playback on a watch URL distinct from home", () => {
    const store = new MemoryStore();
    const apps = new ContinueApps(store);
    const url = `${origin}/watch/episode-1`;
    const resume = desc.resume!(url, 45)!;
    apps.report(
      "myapp",
      { position: 45, duration: 600, paused: false, title: "Episode 1", resume },
      1,
    );
    expect(apps.entries()).toHaveLength(1);
    expect(apps.entries()[0]).toMatchObject({
      app: "myapp",
      url,
      title: "Episode 1",
      position: 45,
      duration: 600,
    });
  });

  test("artwork may come from the App's own host", () => {
    expect(desc.artworkHosts).toContain(new URL(origin).hostname.replace(/^www\./i, ""));
  });
});

describe("Added Web App persistence", () => {
  test("kind marks it apart from built-ins", () => {
    expect(ADDED_APP_KIND).toBe("added");
  });

  test("partition is persist:app-<id>, composable to persist:<spaceId>:app-<id>", () => {
    expect(addedAppPartition("x")).toBe("persist:app-x");
    expect(addedAppPartition("x", "space1")).toBe("persist:space1:app-x");
  });

  test("round-trips through a Store; corrupt entries dropped; kind forced", () => {
    const store = new MemoryStore();
    writeAddedWebApps(store, [record]);
    expect(readAddedWebApps(store)).toEqual([record]);

    store.write("added-apps", [
      { id: "ok", url: "https://x.example/", label: "X" },
      { id: "", url: "https://x.example/" },
      { id: "nourl" },
      "junk",
      null,
    ]);
    const read = readAddedWebApps(store);
    expect(read.map((a) => a.id)).toEqual(["ok"]);
    expect(read[0]!.kind).toBe(ADDED_APP_KIND);
    expect(read[0]!.label).toBe("X");
  });

  test("rename edits the label in the persisted record", () => {
    const store = new MemoryStore();
    writeAddedWebApps(store, [record]);
    const apps = readAddedWebApps(store);
    apps[0]!.label = "Renamed";
    writeAddedWebApps(store, apps);
    expect(readAddedWebApps(store)[0]!.label).toBe("Renamed");
  });
});

describe("URL handling", () => {
  test("a bare host gets https; explicit http/https kept; nothing else accepted", () => {
    expect(normalizeAddedWebAppUrl("example.com")).toBe("https://example.com/");
    expect(normalizeAddedWebAppUrl("  example.com/path  ")).toBe("https://example.com/path");
    expect(normalizeAddedWebAppUrl("https://example.com/")).toBe("https://example.com/");
    expect(normalizeAddedWebAppUrl("http://example.com/")).toBe("http://example.com/");
    expect(normalizeAddedWebAppUrl("   ")).toBeUndefined();
    expect(normalizeAddedWebAppUrl("")).toBeUndefined();
    expect(normalizeAddedWebAppUrl("not a url at all")).toBeUndefined();
    expect(normalizeAddedWebAppUrl("ftp://example.com/")).toBeUndefined();
    expect(normalizeAddedWebAppUrl("javascript:alert(1)")).toBeUndefined();
  });

  test("default label is the host without www.; id is a safe unique slug", () => {
    expect(hostLabel("https://www.example.com/x")).toBe("example.com");
    expect(addedAppId("https://www.Example.com/", [])).toBe("example-com");
    expect(addedAppId("https://example.com/", ["example-com"])).toBe("example-com-2");
    expect(addedAppId("https://example.com/", ["example-com", "example-com-2"])).toBe(
      "example-com-3",
    );
  });
});

describe("Chromium defaults", () => {
  const desc = addedWebAppDescription(record);

  test("own isolated persistent partition, Chromium identity, own origin", () => {
    expect(desc.partition).toBe("persist:app-streaming-example-com");
    expect(desc.identity.userAgent).toContain("Chrome/");
    expect(desc.isOwnOrigin("https://streaming.example.com")).toBe(true);
    expect(desc.isOwnOrigin("https://evil.example.com")).toBe(false);
  });

  test("strict blocking always on for Added Web Apps (ADR 0003): no popups, no downloads, no off-origin redirects", () => {
    expect(desc.strictBlocking).toBe(true);
    expect(desc.refuseDownloads).toBe(true);
  });

  test("default keys, history back, text size 1280, hidden scrollbars, no add-ons/preloads", () => {
    expect(desc.keyCodes).toEqual({
      up: "Up",
      down: "Down",
      left: "Left",
      right: "Right",
      ok: "Return",
      back: "Escape",
    });
    expect(desc.backByHistory).toBe(true);
    expect(desc.textSize).toEqual({ targetWidth: 1280 });
    expect(desc.hideScrollbars).toBe(true);
    expect(desc.addons).toEqual([]);
    expect(desc.enabledAddons).toEqual([]);
    expect(desc.preloads).toEqual([]);
  });
});

describe("AddedWebApp as an App", () => {
  test("first-class App: kind, id, label, playback passthrough, history Back", () => {
    const port = new FakeYouTube();
    const app = new AddedWebApp(port, record.id, record.label, new FakeClock());
    expect(app.kind).toBe("added");
    expect(app.id).toBe(record.id);
    expect(app.label).toBe(record.label);
    expect(app.showVolume).toBe(true);

    app.sendKey("ok");
    app.playPause();
    expect(port.calls.map((c) => c.call)).toEqual(["sendKey", "playPause"]);

    // Back at home leaves; away it goes back in the page.
    expect(app.back()).toBe("leave");
    port.emit({ type: "route", home: false, url: "https://streaming.example.com/watch/1" });
    expect(app.back()).toBe("handled");
    expect(port.calls.some((c) => c.call === "sendKey" && c.args[0] === "back")).toBe(true);
  });

  test("emits App events (not route) and supports Text size passthrough", () => {
    const port = new FakeYouTube();
    const app = new AddedWebApp(port, record.id, record.label, new FakeClock());
    const events: string[] = [];
    app.onEvent((e) => events.push(e.type));
    port.emit({ type: "loaded" });
    port.emit({ type: "route", home: false, url: "https://streaming.example.com/watch/1" });
    expect(events).toEqual(["loaded"]);
    app.setTextSize("larger");
    expect(app.host).toBe(port);
  });
});

describe("probed site config (Ticket #89)", () => {
  test("siteConfigFromProbe keeps only known good fields; a failed probe yields nothing", () => {
    expect(siteConfigFromProbe({ failed: true, title: "x" })).toEqual({});
    expect(siteConfigFromProbe(undefined)).toEqual({});
    expect(
      siteConfigFromProbe({
        title: "NetMirror",
        name: "NM",
        icon: "https://x.example/i.png",
        homeUrl: "https://net11.cc/",
        gated: true,
        failed: false,
        searchUrlFor: "https://x.example/s?q=%s",
        textSize: 1440.4,
        hideScrollbars: false,
        backByHistory: false,
        focus: { selectors: [".card"], layout: { rows: { row: ".rail" } } },
      }),
    ).toEqual({
      title: "NetMirror",
      icon: "https://x.example/i.png",
      searchUrlFor: "https://x.example/s?q=%s",
      textSize: 1440,
      hideScrollbars: false,
      backByHistory: false,
      focus: { selectors: [".card"], layout: { rows: { row: ".rail" } } },
      gated: true,
    });
    // junk dropped
    expect(
      siteConfigFromProbe({
        textSize: -1,
        hideScrollbars: "yes",
        searchUrlFor: "  ",
        title: "",
      } as never),
    ).toEqual({});
  });

  test("persisted probed site config round-trips; corrupt site dropped", () => {
    const store = new MemoryStore();
    const withSite: AddedWebAppRecord = {
      ...record,
      site: {
        searchUrlFor: "https://x.example/s?q=%s",
        textSize: 1440,
        focus: { layout: { rows: { row: ".rail" } } },
      },
    };
    writeAddedWebApps(store, [withSite]);
    expect(readAddedWebApps(store)[0]!.site?.textSize).toBe(1440);
    expect(readAddedWebApps(store)[0]!.site?.focus?.layout?.rows?.row).toBe(".rail");

    store.write("added-apps", [
      { id: "x", url: "https://x.example/", site: "junk" },
      { ...record, site: { textSize: -5 } },
    ]);
    const read = readAddedWebApps(store);
    expect(read.find((r) => r.id === "x")!.site).toBeUndefined();
    expect(read.find((r) => r.id === record.id)!.site).toBeUndefined();
  });

  test("addedWebAppDescription merges probed config; defaults textSize=1280, hideScrollbars, backByHistory", () => {
    const plain = addedWebAppDescription(record);
    expect(plain.textSize).toEqual({ targetWidth: 1280 });
    expect(plain.hideScrollbars).toBe(true);
    expect(plain.backByHistory).toBe(true);
    expect(plain.focus).toEqual({ layout: {} });
    expect(plain.search).toBeUndefined();

    const probed = addedWebAppDescription({
      ...record,
      site: {
        searchUrlFor: "https://streaming.example.com/search?q=%s",
        textSize: 1440,
        hideScrollbars: false,
        backByHistory: false,
        focus: { selectors: [".card"], layout: { rows: { row: ".rail" } } },
      },
    });
    expect(probed.textSize).toEqual({ targetWidth: 1440 });
    expect(probed.hideScrollbars).toBe(false);
    expect(probed.backByHistory).toBe(false);
    expect(probed.focus?.selectors).toEqual([".card"]);
    expect(probed.focus?.layout?.rows?.row).toBe(".rail");
    expect(probed.search).toBeTruthy();
    expect(probed.search!.urlFor("hello world")).toBe(
      "https://streaming.example.com/search?q=hello%20world",
    );
    expect(probed.search!.isSearchUrl("https://streaming.example.com/search?q=hello%20world")).toBe(
      true,
    );
    expect(probed.search!.isSearchUrl("https://streaming.example.com/watch/1")).toBe(false);
    expect(probed.search!.placeholder).toContain(record.label);
  });

  test("Couch's generic focus ring + <video> layer; no per-site playback adapter or extra preloads", () => {
    const desc = addedWebAppDescription(record);
    expect(desc.focus).toBeTruthy(); // generic D-pad ring (#88)
    expect(desc.preloads).toEqual([]);
    expect((desc as { playback?: unknown }).playback).toBeUndefined(); // generic <video> layer
  });

  test("addedAppEntry: probed icon, else hostname + coloured badge fallback", () => {
    const base = addedAppEntry(record);
    expect(base.icon).toContain("<svg"); // coloured badge, not blank
    expect(base.icon.toLowerCase()).toContain("s"); // hostname first letter
    expect(base.kind).toBe(ADDED_APP_KIND);

    const hostnameBadge = addedAppEntry({ ...record, label: "Whatever" }).icon;
    expect(hostnameBadge).toBe(base.icon); // badge keyed by hostname, not label

    const dataUri = "data:image/png;base64,iVBORw0KGgo=";
    const probedIcon = addedAppEntry({
      ...record,
      site: { icon: dataUri },
    }).icon;
    expect(probedIcon).toContain(dataUri);
    expect(probedIcon).toContain("<image");

    // remote https:// URLs are blocked by renderer CSP; fall back cleanly to the badge
    const remoteIcon = addedAppEntry({
      ...record,
      site: { icon: "https://x.example/icon.png" },
    }).icon;
    expect(remoteIcon).toBe(base.icon);
    expect(remoteIcon).not.toContain("<image");

    // a stable colour per hostname
    expect(addedAppEntry(record).icon).toBe(base.icon);
  });
});

describe("AddedWebApp typing from probed searchUrlFor (Ticket #89)", () => {
  test("no typing without probed search; typing passthrough when searchUrlFor known", () => {
    const port = new FakeYouTube();
    const noSearch = new AddedWebApp(port, record.id, record.label, new FakeClock());
    expect(noSearch.typing).toBeUndefined();

    const app = new AddedWebApp(port, record.id, record.label, new FakeClock(), {
      searchUrlFor: "https://streaming.example.com/search?q=%s",
    });
    expect(app.typing).toBeTruthy();
    expect(app.typing!.label).toBe(`Search ${record.label}`);
    app.typing!.submitSearch("hello");
    app.typing!.showSearchBar("hello");
    app.typing!.captureText(true);
    expect(port.calls.some((c) => c.call === "submitSearch")).toBe(true);
    expect(port.calls.some((c) => c.call === "showSearchBar")).toBe(true);
    expect(port.calls.some((c) => c.call === "captureText")).toBe(true);
  });
});
