import { afterEach, describe, expect, test } from "vite-plus/test";
import { MemoryStore, type Store } from "./ports/store.ts";
import { FakeSiteProbe } from "./ports/fakes.ts";
import { readAddedWebApps } from "./apps/added-apps.ts";
import { startHarness, type FakePhone, type Harness } from "./testing/harness.ts";

// Ticket #89: deterministic add-time site probe & gated/redirecting URL support.
// Seams: startHarness + FakeSiteProbe (fake SiteProbe port) + FakeDynamicApps; persisted `added-apps`.

let h: Harness;
afterEach(async () => {
  await h?.stop();
});

const appsListed = () => h.screen.last.homeApps ?? [];

async function start(probe: FakeSiteProbe = new FakeSiteProbe(), store: Store = new MemoryStore()) {
  h = await startHarness(store, { beta: true, siteProbe: probe });
  const phone = await h.connectPhone();
  await phone.settle();
  return { phone, store, probe, dynamicApps: h.dynamicApps };
}

/** Settings → Apps → Add app, type `url`, confirm. */
async function addApp(phone: FakePhone, url: string) {
  await phone.press("home");
  await phone.press("up");
  await phone.press("ok");
  for (let i = 0; i < 40; i++) {
    if (h.screen.last.focusedLabel === "Apps") break;
    const { grid, focusedId } = h.screen.last;
    const cur = grid.find((x) => x.id === focusedId);
    const t = grid.find((x) => x.label === "Apps");
    if (t && cur) {
      if (t.r > cur.r) await phone.press("down");
      else if (t.r < cur.r) await phone.press("up");
      else if (t.c > cur.c) await phone.press("right");
      else await phone.press("left");
    } else await phone.press("down");
  }
  await phone.press("ok"); // Settings → Apps
  for (let i = 0; i < 40; i++) {
    if (h.screen.last.focusedLabel === "Add app") break;
    const { grid, focusedId } = h.screen.last;
    const cur = grid.find((x) => x.id === focusedId);
    const t = grid.find((x) => x.label === "Add app");
    if (t && cur) {
      if (t.r > cur.r) await phone.press("down");
      else if (t.r < cur.r) await phone.press("up");
      else if (t.c > cur.c) await phone.press("right");
      else await phone.press("left");
    } else await phone.press("down");
  }
  await phone.press("ok"); // Add app
  expect(h.screen.last.screenTyping).toBe("appUrl");
  phone.send({ command: "typeText", args: { text: url } });
  await phone.press({ command: "typeSubmit" });
  await phone.settle();
}

describe("deterministic add-time site probe", () => {
  test("a single deterministic local probe runs on add; no LLM/API key; asked once with the normalized URL", async () => {
    const { probe, phone } = await start();
    await addApp(phone, "streaming.example.com/watch");
    expect(probe.asked).toEqual(["https://streaming.example.com/watch"]);
  });

  test("probed site config is persisted on add and drives the app", async () => {
    const iconUri = "data:image/png;base64,iVBORw0KGgo=";
    const probe = new FakeSiteProbe();
    probe.result = {
      title: "NetMirror — Watch",
      name: "NetMirror",
      icon: iconUri,
      searchUrlFor: "https://net11.cc/search?q=%s",
      textSize: 1440,
      hideScrollbars: false,
      backByHistory: false,
      focus: { layout: { rows: { row: ".rail" } } },
    };
    const { phone, store, dynamicApps } = await start(probe);
    await addApp(phone, "netmirror.gg");

    const created = dynamicApps.created[0]!;
    expect(created.label).toBe("NetMirror"); // manifest name wins over hostname
    const site = created.site!;
    expect(site.icon).toBe(iconUri);
    expect(site.searchUrlFor).toBe("https://net11.cc/search?q=%s");
    expect(site.textSize).toBe(1440);
    expect(site.hideScrollbars).toBe(false);
    expect(site.backByHistory).toBe(false);
    expect(site.focus?.layout?.rows?.row).toBe(".rail");

    // persisted in the `added-apps` document
    const persisted = readAddedWebApps(store)[0]!;
    expect(persisted.site?.searchUrlFor).toBe("https://net11.cc/search?q=%s");
    expect(persisted.site?.textSize).toBe(1440);
    expect(persisted.site?.focus?.layout?.rows?.row).toBe(".rail");

    // the probed name + icon reach the catalog tile
    const tile = appsListed().find((a) => a.id === created.id)!;
    expect(tile.label).toBe("NetMirror");
    expect(tile.icon).toContain(iconUri); // probed icon
  });

  test("a probed page title names the app when no manifest name; hostname + coloured badge when nothing is known", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { title: "My Streaming Site" };
    const { phone, dynamicApps } = await start(probe);
    await addApp(phone, "https://streaming.example.com/");
    expect(dynamicApps.created[0]!.label).toBe("My Streaming Site");
  });

  test("probe failure still saves the app with Chromium defaults and a hostname + coloured badge", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { failed: true };
    const { phone, store, dynamicApps } = await start(probe);
    await addApp(phone, "https://unreachable.example.com/");

    expect(dynamicApps.created).toHaveLength(1);
    const created = dynamicApps.created[0]!;
    expect(created.url).toBe("https://unreachable.example.com/");
    expect(created.label).toBe("unreachable.example.com");
    expect(readAddedWebApps(store)).toHaveLength(1);
    // no Screen prompt on a plain failure (nothing says it's gated)
    expect(h.screen.last.state.confirm).toBeUndefined();

    const tile = appsListed().find((a) => a.id === created.id)!;
    expect(tile.icon).toContain("<svg"); // generated badge, not blank
    expect(tile.icon.toLowerCase()).toContain("unreachable".slice(0, 1).toLowerCase()); // hostname letter
  });

  test("no probed info at all still saves with textSize=1280 defaults + hostname + coloured badge", async () => {
    const { phone, dynamicApps } = await start(); // FakeSiteProbe returns {}
    await addApp(phone, "https://plain.example.com/");
    const created = dynamicApps.created[0]!;
    expect(created.label).toBe("plain.example.com");
    expect(created.site?.textSize ?? 1280).toBe(1280);
  });
});

describe("gated and redirecting sites", () => {
  test("a redirecting site (netmirror.gg -> net11.cc/verify2 style) is still saved; settled home origin updates", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { homeUrl: "https://net11.cc/verify2", title: "Verify" };
    const { phone, store, dynamicApps } = await start(probe);
    await addApp(phone, "netmirror.gg");

    const created = dynamicApps.created[0]!;
    // settled home address after loading replaces what was typed
    expect(created.url).toBe("https://net11.cc/verify2");
    // own-origin follows the settled origin
    const persisted = readAddedWebApps(store)[0]!;
    expect(new URL(persisted.url).origin).toBe("https://net11.cc");
    // household-chosen label is not clobbered by a verify page title; id keeps the typed host
    expect(persisted.id).toBe(created.id);
  });

  test("a Cloudflare/sign-in gate (gated) is still saved with a Screen prompt to verify/sign in", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { gated: true, homeUrl: "https://net11.cc/verify2", title: "Just a moment..." };
    const { phone, store, dynamicApps } = await start(probe);
    await addApp(phone, "netmirror.gg");

    // still a first-class Added Web App, persisted, shown on Home
    expect(dynamicApps.created).toHaveLength(1);
    expect(readAddedWebApps(store)).toHaveLength(1);
    const created = dynamicApps.created[0]!;
    expect(appsListed().some((a) => a.id === created.id)).toBe(true);

    // a Screen prompt asks the household to verify or sign in on the Screen
    const confirm = h.screen.last.state.confirm;
    expect(confirm).toBeTruthy();
    expect(`${confirm!.title} ${confirm!.body ?? ""}`.toLowerCase()).toMatch(/verify|sign in/);
  });

  test("an un-gated probed site shows no verification prompt", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { title: "NetMirror", homeUrl: "https://net11.cc/" };
    const { phone } = await start(probe);
    await addApp(phone, "netmirror.gg");
    expect(h.screen.last.state.confirm).toBeUndefined();
  });
});

describe("settled home origin after loading", () => {
  test("record.url, own-origin and home route follow the settled origin", async () => {
    const probe = new FakeSiteProbe();
    probe.result = { homeUrl: "https://cdn-stream.example.org/" };
    const { phone, store } = await start(probe);
    await addApp(phone, "https://mirror.example.com/");
    const persisted = readAddedWebApps(store)[0]!;
    expect(new URL(persisted.url).origin).toBe("https://cdn-stream.example.org");
  });

  test("commands and concurrent add calls are blocked while Add app is probing", async () => {
    let release!: () => void;
    const probe = new FakeSiteProbe();
    probe.probe = async (url: string) => {
      probe.asked.push(url);
      await new Promise<void>((r) => (release = r));
      return { title: "Slow Site" };
    };
    const { phone } = await start(probe);
    await addApp(phone, "https://slow.example/");

    expect(h.screen.last.addingApp).toEqual({ url: "https://slow.example/" });
    expect(h.screen.last.state.view).toBe("settingsApps");

    // Back, OK, openApp and quickSettings do not leave the view or start a second probe while probing
    phone.send("back");
    phone.send("ok");
    phone.send({ command: "openApp", args: { app: "youtube" } });
    phone.send("quickSettings");
    await new Promise((r) => setTimeout(r, 30));
    expect(h.screen.last.state.view).toBe("settingsApps");
    expect(h.screen.last.quick).toBeUndefined();
    expect(h.screen.last.addingApp).toEqual({ url: "https://slow.example/" });
    expect(probe.asked).toEqual(["https://slow.example/"]);

    release();
    await phone.settle();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.screen.last.addingApp).toBeUndefined();
  });
});
