import { afterEach, describe, expect, test } from "vite-plus/test";
import { MemoryStore, type Store } from "./ports/store.ts";
import { FakeSiteProbe, type FakeWebApp } from "./ports/fakes.ts";
import { readAddedWebApps, type AddedWebAppRecord } from "./apps/added-apps.ts";
import { startHarness, type FakePhone, type Harness } from "./testing/harness.ts";

// Ticket #90: in-place Re-scan from Quick settings & Settings.
// Seams: startHarness + fake dynamic-app port (FakeDynamicApps) + fake SiteProbe; persisted `added-apps`.

let h: Harness;
afterEach(async () => {
  await h?.stop();
});

const RECORD = (over: Partial<AddedWebAppRecord> = {}): AddedWebAppRecord => ({
  id: "streaming",
  kind: "added",
  label: "streaming.example.com",
  url: "https://streaming.example.com/",
  ...over,
});

async function start(
  probe: FakeSiteProbe = new FakeSiteProbe(),
  record: Partial<AddedWebAppRecord> = {},
  store: Store = new MemoryStore(),
) {
  store.write("added-apps", [RECORD(record)]);
  store.write("home.apps", { order: ["streaming"], hidden: [] });
  h = await startHarness(store, { beta: true, siteProbe: probe });
  const phone = await h.connectPhone();
  await phone.settle();
  return { phone, store, probe, dynamicApps: h.dynamicApps };
}

const quick = () => h.screen.last.quick;
const settle = () => new Promise((r) => setTimeout(r, 30));

async function openFrontApp(phone: FakePhone, id = "streaming") {
  await phone.press({ command: "openApp", args: { app: id } });
  await phone.settle();
  expect(h.screen.last.state.view).toBe("app");
}

/** Move focus to `label`. */
async function focusLabel(phone: FakePhone, label: string) {
  for (let i = 0; i < 40; i++) {
    if (h.screen.last.focusedLabel === label) return;
    const { grid, focusedId } = h.screen.last;
    const cur = grid.find((x) => x.id === focusedId);
    const t = grid.find((x) => x.label === label);
    if (!t)
      throw new Error(`no row labelled "${label}" in ${JSON.stringify(grid.map((g) => g.label))}`);
    if (!cur) {
      await phone.press("down");
      continue;
    }
    if (t.r > cur.r) await phone.press("down");
    else if (t.r < cur.r) await phone.press("up");
    else if (t.c > cur.c) await phone.press("right");
    else await phone.press("left");
  }
  expect(h.screen.last.focusedLabel).toBe(label);
}

/** Settings → Apps → <app> menu open. */
async function openSettingsMenu(phone: FakePhone, appLabel: string) {
  await phone.press("home");
  await phone.press("up");
  await phone.press("ok");
  await focusLabel(phone, "Apps");
  await phone.press("ok");
  expect(h.screen.last.state.view).toBe("settingsApps");
  await focusLabel(phone, appLabel);
  await phone.press("ok");
  expect(h.screen.last.appMenu).toBeTruthy();
}

describe("Re-scan row visibility", () => {
  test("Quick settings shows Re-scan only while an Added Web App is in front", async () => {
    const { phone } = await start();

    // Home: no Re-scan
    await phone.press("quickSettings");
    await settle();
    expect(quick()?.items.some((i) => i.id === "rescan")).toBe(false);
    h.app.screenCommand({ command: "quickClose" });
    await settle();

    // Added Web App in front: Re-scan
    await openFrontApp(phone);
    await phone.press("quickSettings");
    await settle();
    const row = quick()?.items.find((i) => i.id === "rescan");
    expect(row).toBeTruthy();
    expect(row!.label).toBe("Re-scan");
  });

  test("a built-in App in front has no Re-scan row", async () => {
    const { phone } = await start();
    await phone.press({ command: "openApp", args: { app: "youtube" } });
    await phone.settle();
    await phone.press("quickSettings");
    await settle();
    expect(quick()?.items.some((i) => i.id === "rescan")).toBe(false);
  });

  test("Settings → Apps → <App> lists Re-scan for an Added Web App only", async () => {
    const { phone } = await start();
    await openSettingsMenu(phone, "streaming.example.com");
    expect(h.screen.last.grid.map((g) => g.label)).toContain("Re-scan");
  });
});

describe("Re-scan scans the live page in place, without reloading", () => {
  test("Quick settings Re-scan probes once, refreshes persisted site config, no restart/recreate", async () => {
    const probe = new FakeSiteProbe();
    probe.result = {
      title: "Streaming Now",
      icon: "https://streaming.example.com/icon.png",
      searchUrlFor: "https://streaming.example.com/search?q=%s",
      homeUrl: "https://streaming.example.com/home",
      focus: { selectors: [".card"], layout: { rows: { row: ".rail" } } },
      textSize: 1440,
      hideScrollbars: false,
      backByHistory: false,
    };
    const { phone, store, probe: p, dynamicApps } = await start(probe);

    await openFrontApp(phone);
    const app = dynamicApps.apps.get("streaming")! as FakeWebApp;
    const restartsBefore = app.calls.filter((c) => c.call === "restart").length;
    const createdBefore = dynamicApps.created.length;

    await phone.press("quickSettings");
    await settle();
    // find + press Re-scan
    expect(quick()!.items.some((i) => i.id === "rescan")).toBe(true);
    h.app.screenCommand({ command: "quickPick", args: { item: "rescan" } });
    await phone.settle();
    await settle();

    // probed exactly once, with the app's address; nothing reloaded or recreated
    expect(p.asked).toHaveLength(1);
    expect(app.calls.filter((c) => c.call === "restart").length).toBe(restartsBefore);
    expect(dynamicApps.created.length).toBe(createdBefore);
    expect(dynamicApps.apps.get("streaming")).toBe(app);
    expect(dynamicApps.applied.length).toBe(1);

    // refreshed config persisted
    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.site?.searchUrlFor).toBe("https://streaming.example.com/search?q=%s");
    expect(persisted.site?.focus?.selectors).toEqual([".card"]);
    expect(persisted.site?.focus?.layout?.rows?.row).toBe(".rail");
    expect(persisted.site?.textSize).toBe(1440);
    expect(persisted.site?.hideScrollbars).toBe(false);
    expect(persisted.site?.backByHistory).toBe(false);
    expect(persisted.site?.icon).toBe("https://streaming.example.com/icon.png");
    // settled home origin refreshed
    expect(persisted.url).toBe("https://streaming.example.com/home");
  });

  test("Settings → Apps Re-scan scans in place without reloading", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { searchUrlFor: "https://streaming.example.com/find?q=%s" };
    const { phone, store, probe: p, dynamicApps } = await start(probe);

    await openSettingsMenu(phone, "streaming.example.com");
    const app = dynamicApps.apps.get("streaming")! as FakeWebApp;
    const restartsBefore = app.calls.filter((c) => c.call === "restart").length;

    await focusLabel(phone, "Re-scan");
    await phone.press("ok");
    await phone.settle();
    await settle();

    expect(p.asked).toHaveLength(1);
    expect(app.calls.filter((c) => c.call === "restart").length).toBe(restartsBefore);
    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.site?.searchUrlFor).toBe("https://streaming.example.com/find?q=%s");
  });
});

describe("Re-scan name policy", () => {
  test("preserves a user-edited name", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { title: "Some Scraped Title", icon: "https://streaming.example.com/i.png" };
    const { phone, store } = await start(probe, { label: "My Streaming", renamed: true });

    await openFrontApp(phone);
    await phone.press("quickSettings");
    await settle();
    expect(quick()!.items.some((i) => i.id === "rescan")).toBe(true);
    h.app.screenCommand({ command: "quickPick", args: { item: "rescan" } });
    await phone.settle();
    await settle();

    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.label).toBe("My Streaming");
  });

  test("a name typed by hand in Rename is preserved across Re-scan", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { title: "Some Scraped Title" };
    const { phone, store } = await start(probe);

    await openSettingsMenu(phone, "streaming.example.com");
    await focusLabel(phone, "Rename");
    await phone.press("ok");
    phone.send({ command: "typeText", args: { text: "My Streaming" } });
    await phone.press({ command: "typeSubmit" });
    await phone.settle();

    // re-scan after renaming
    await focusLabel(phone, "Re-scan");
    await phone.press("ok");
    await phone.settle();
    await settle();

    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.label).toBe("My Streaming");
  });

  test("Rename preserves only the user-edited label; Re-scan still refreshes a stale or missing site icon", async () => {
    const probe = new FakeSiteProbe();
    probe.result = {
      title: "Scraped Site Title",
      icon: "https://streaming.example.com/fresh-icon.png",
    };
    const { phone, store } = await start(probe, {
      label: "My Streaming",
      renamed: true,
      labelSource: "user",
      site: { icon: "https://streaming.example.com/stale-gate-icon.png" },
    });

    await openSettingsMenu(phone, "My Streaming");
    await focusLabel(phone, "Re-scan");
    await phone.press("ok");
    await phone.settle();
    await settle();

    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.label).toBe("My Streaming");
    expect(persisted.site?.icon).toBe("https://streaming.example.com/fresh-icon.png");
  });

  test("Re-scan on a gated page preserves all prior persisted config (search, focus, text size, scrollbars, back policy, icon, home URL, label)", async () => {
    const probe = new FakeSiteProbe();
    probe.result = {
      gated: true,
      homeUrl: "https://streaming.example.com/cdn-cgi/challenge",
      title: "Just a moment...",
      icon: "https://streaming.example.com/cf-favicon.ico",
    };
    const { phone, store, dynamicApps } = await start(probe, {
      label: "streaming.example.com",
      labelSource: "gate",
      url: "https://streaming.example.com/home",
      site: {
        icon: "https://streaming.example.com/known-icon.png",
        searchUrlFor: "https://streaming.example.com/search?q=%s",
        focus: { selectors: [".card"], layout: { rows: { row: ".rail" } } },
        textSize: 1440,
        hideScrollbars: false,
        backByHistory: false,
      },
    });

    await openSettingsMenu(phone, "streaming.example.com");
    await focusLabel(phone, "Re-scan");
    await phone.press("ok");
    await phone.settle();
    await settle();

    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.url).toBe("https://streaming.example.com/home");
    expect(persisted.label).toBe("streaming.example.com");
    expect(persisted.site).toEqual({
      icon: "https://streaming.example.com/known-icon.png",
      searchUrlFor: "https://streaming.example.com/search?q=%s",
      focus: { selectors: [".card"], layout: { rows: { row: ".rail" } } },
      textSize: 1440,
      hideScrollbars: false,
      backByHistory: false,
    });
    expect(dynamicApps.applied).toHaveLength(0);
  });

  test("a failed Re-scan keeps the previously persisted site config intact", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { failed: true };
    const { phone, store } = await start(probe, {
      label: "Streaming",
      site: {
        icon: "https://streaming.example.com/icon.png",
        searchUrlFor: "https://streaming.example.com/search?q=%s",
        textSize: 1440,
      },
    });

    await openSettingsMenu(phone, "Streaming");
    await focusLabel(phone, "Re-scan");
    await phone.press("ok");
    await phone.settle();
    await settle();

    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.site?.icon).toBe("https://streaming.example.com/icon.png");
    expect(persisted.site?.searchUrlFor).toBe("https://streaming.example.com/search?q=%s");
    expect(persisted.site?.textSize).toBe(1440);
    expect(h.screen.last.state.toast).toBe("Couldn't re-scan Streaming");
  });

  test("overwrites a fallback title when not manually renamed", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { title: "Real Streaming Name" };
    const { phone, store } = await start(probe, { label: "streaming.example.com" });

    await openFrontApp(phone);
    await phone.press("quickSettings");
    await settle();
    expect(quick()!.items.some((i) => i.id === "rescan")).toBe(true);
    h.app.screenCommand({ command: "quickPick", args: { item: "rescan" } });
    await phone.settle();
    await settle();

    expect(readAddedWebApps(store).find((a) => a.id === "streaming")!.label).toBe(
      "Real Streaming Name",
    );
  });

  test("overwrites a fallback icon when not manually renamed", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { icon: "https://streaming.example.com/icon-192.png" };
    const { phone, store } = await start(probe, { label: "streaming.example.com" });

    await openSettingsMenu(phone, "streaming.example.com");
    await focusLabel(phone, "Re-scan");
    await phone.press("ok");
    await phone.settle();
    await settle();

    const persisted = readAddedWebApps(store).find((a) => a.id === "streaming")!;
    expect(persisted.site?.icon).toBe("https://streaming.example.com/icon-192.png");
  });
});
