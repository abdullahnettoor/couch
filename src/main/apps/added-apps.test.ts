import { describe, expect, test } from "vite-plus/test";
import { FakeClock, FakeYouTube } from "../ports/fakes.ts";
import { AddedWebApp } from "./added-web-app.ts";
import {
  ADDED_APP_KIND,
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

const record: AddedWebAppRecord = {
  id: "streaming-example-com",
  kind: ADDED_APP_KIND,
  label: "streaming.example.com",
  url: "https://streaming.example.com/watch",
};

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
