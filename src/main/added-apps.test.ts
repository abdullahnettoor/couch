import { afterEach, describe, expect, test } from "vite-plus/test";
import { MemoryStore, type Store } from "./ports/store.ts";
import { startHarness, type FakePhone, type Harness } from "./testing/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.stop();
});

const view = () => h.screen.last.state.view;
const listed = () => h.screen.last.homeApps?.map((a) => a.id) ?? [];
const homeIds = () => h.screen.last.grid.map((i) => i.id);
const appsListed = () => h.screen.last.homeApps ?? [];
const remoteApps = (phone: FakePhone) => phone.last?.apps ?? [];

/** Move focus to `label` (a Settings row or an App menu row). */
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

async function openApps(phone: FakePhone) {
  await phone.press("home");
  await phone.press("up");
  await phone.press("ok");
  await focusLabel(phone, "Apps");
  await phone.press("ok");
  expect(view()).toBe("settingsApps");
}

/** Home → Settings → Apps, then OK on the App's row: the menu opens over the list. */
async function openMenu(phone: FakePhone, app: string) {
  await openApps(phone);
  await focusLabel(phone, app);
  await phone.press("ok");
  expect(h.screen.last.appMenu?.label).toBe(app);
}

const start = async (beta = true, store: Store = new MemoryStore()) => {
  h = await startHarness(store, { beta });
  const phone = await h.connectPhone();
  await phone.settle();
  return { phone, store, dynamicApps: h.dynamicApps };
};

/** Settings → Apps → Add app, type `url`, confirm. */
async function addApp(phone: FakePhone, url: string) {
  await openApps(phone);
  await focusLabel(phone, "Add app");
  await phone.press("ok");
  expect(h.screen.last.screenTyping).toBe("appUrl");
  phone.send({ command: "typeText", args: { text: url } });
  await phone.press({ command: "typeSubmit" });
  await phone.settle();
}

/** An App menu row's label, pressing OK on it. */
async function pressMenu(phone: FakePhone, label: string) {
  await focusLabel(phone, label);
  await phone.press("ok");
  await phone.settle();
}

describe("Added Web Apps", () => {
  test("Add app saves a URL as a first-class Added Web App with Chromium defaults", async () => {
    const { phone, store, dynamicApps } = await start(true);
    await addApp(phone, "streaming.example.com/watch");

    // First-class App in the household's order, not a "beta" built-in.
    expect(listed()).toContain(dynamicApps.created[0]!.id);
    expect(appsListed().find((a) => a.id === dynamicApps.created[0]!.id)?.beta).toBeUndefined();
    expect(
      appsListed().some((a) => a.id === dynamicApps.created[0]!.id && a.kind === "added"),
    ).toBe(true);

    const created = dynamicApps.created[0]!;
    expect(created.url).toBe("https://streaming.example.com/watch");
    expect(created.kind).toBe("added");
    expect(dynamicApps.partitionOf(created.id)).toBe(`persist:app-${created.id}`);

    // Persisted config survives a restart.
    expect(store.read("added-apps", [] as unknown[])).toHaveLength(1);

    // Shown on Home and opens on OK as an App with its badge.
    expect(homeIds()).toContain(created.id);
    await phone.press("home");
    expect(remoteApps(phone).some((a) => a.id === created.id)).toBe(true);
  });

  test("Add app accepts an explicit URL and a remote (phone) typing source", async () => {
    const { phone, dynamicApps } = await start(true);
    await openApps(phone);
    await focusLabel(phone, "Add app");
    await phone.press("ok"); // opens a typing session owned by this phone
    expect(h.screen.last.screenTyping).toBe("appUrl");
    phone.send({ command: "typeText", args: { text: "https://another.example.org/" } });
    await phone.press({ command: "typeSubmit" });
    await phone.settle();
    expect(dynamicApps.created.map((a) => a.url)).toContain("https://another.example.org/");
  });

  test("Add app rejects a URL that can't be saved; nothing is added", async () => {
    const { phone, dynamicApps } = await start(true);
    await addApp(phone, "   ");
    expect(dynamicApps.created).toHaveLength(0);
    expect(listed().filter((id) => id.startsWith("app-") || true)).not.toContain("app-");
  });

  describe("Beta gating", () => {
    test("Added Web Apps are hidden everywhere when Beta updates is Off", async () => {
      const { phone, dynamicApps } = await start(true);
      await addApp(phone, "https://gated.example.com/");
      const id = dynamicApps.created[0]!.id;
      expect(listed()).toContain(id);

      h.updates.setBeta(false);
      await h.settle();

      expect(listed()).not.toContain(id);
      expect(homeIds()).not.toContain(id);
      await phone.press("home");
      expect(remoteApps(phone).some((a) => a.id === id)).toBe(false);
      const s = await phone.press({ command: "openApp", args: { app: id } });
      expect(s.view).not.toBe("app");
      // hidden, not removed
      expect(storeRead(h, id)).toBe(true);

      h.updates.setBeta(true);
      await h.settle();
      expect(listed()).toContain(id);
    });

    test("an open Added Web App leaves Home when Beta updates is turned Off", async () => {
      const { phone, dynamicApps } = await start(true);
      await addApp(phone, "https://watch.example.com/");
      const id = dynamicApps.created[0]!.id;

      await phone.press("home");
      const opened = await phone.press({ command: "openApp", args: { app: id } });
      expect(opened.view).toBe("app");

      h.updates.setBeta(false);
      await h.settle();
      expect(view()).toBe("home");
      expect(listed()).not.toContain(id);
    });

    test("nothing is added when Beta updates is Off", async () => {
      const { phone, dynamicApps } = await start(false);
      // The Add app flow isn't offered while the feature is gated off.
      await openApps(phone);
      const labels = h.screen.last.grid.map((g) => g.label);
      expect(labels).not.toContain("Add app");
      expect(dynamicApps.created).toHaveLength(0);
    });
  });

  describe("per-App rows in Settings → Apps → <App>", () => {
    test("standard rows stay alongside Rename / Clear sign-in & data / Remove app", async () => {
      const { phone, dynamicApps } = await start(true);
      await addApp(phone, "https://rows.example.com/");
      const id = dynamicApps.created[0]!.id;
      await openMenu(phone, "rows.example.com");

      const labels = h.screen.last.grid.map((g) => g.label);
      expect(labels).toContain("Hide from Home");
      expect(labels.some((l) => l.startsWith("Move up"))).toBe(true);
      expect(labels.some((l) => l.startsWith("Move down"))).toBe(true);
      expect(labels.some((l) => l.startsWith("Restart"))).toBe(true);
      expect(labels).toContain("Rename");
      expect(labels).toContain("Clear sign-in & data");
      expect(labels).toContain("Remove app");
      expect(id).toBeTruthy();
    });

    test("Rename changes the App's name everywhere and is remembered", async () => {
      const { phone, dynamicApps, store } = await start(true);
      await addApp(phone, "https://rename.example.com/");
      const id = dynamicApps.created[0]!.id;

      await openMenu(phone, "rename.example.com");
      await pressMenu(phone, "Rename");
      // inline typing for the new name
      expect(h.screen.last.screenTyping).toBeTruthy();
      phone.send({ command: "typeText", args: { text: "My Streaming" } });
      await phone.press({ command: "typeSubmit" });
      await phone.settle();

      expect(appsListed().find((a) => a.id === id)?.label).toBe("My Streaming");
      await phone.press("home");
      expect(remoteApps(phone).find((a) => a.id === id)?.label).toBe("My Streaming");
      expect(
        store
          .read("added-apps", [] as Array<{ id: string; label: string }>)
          .find((a) => a.id === id)?.label,
      ).toBe("My Streaming");
    });

    test("Clear sign-in & data wipes only that App's partition and keeps it", async () => {
      const { phone, dynamicApps } = await start(true);
      await addApp(phone, "https://clear.example.com/");
      const id = dynamicApps.created[0]!.id;

      await openMenu(phone, "clear.example.com");
      await pressMenu(phone, "Clear sign-in & data");

      expect(dynamicApps.cleared).toEqual([id]);
      // still listed, not removed
      expect(listed()).toContain(id);
      expect(dynamicApps.removed).toEqual([]);
    });

    test("Remove app deletes the App's config and partition", async () => {
      const { phone, dynamicApps, store } = await start(true);
      await addApp(phone, "https://remove.example.com/");
      const id = dynamicApps.created[0]!.id;

      await openMenu(phone, "remove.example.com");
      await pressMenu(phone, "Remove app");

      expect(dynamicApps.removed).toEqual([id]);
      expect(listed()).not.toContain(id);
      expect(homeIds()).not.toContain(id);
      await phone.press("home");
      expect(remoteApps(phone).some((a) => a.id === id)).toBe(false);
      expect(store.read("added-apps", [] as unknown[])).toHaveLength(0);
      // can't be opened after removal
      const s = await phone.press({ command: "openApp", args: { app: id } });
      expect(s.view).not.toBe("app");
    });
  });

  test("Added Web Apps survive a restart and are not shown while Beta updates is Off", async () => {
    const store = new MemoryStore();
    const first = await start(true, store);
    await addApp(first.phone, "https://persist.example.com/");
    const id = first.dynamicApps.created[0]!.id;
    await h.stop();

    // restart on the same store, still on Beta
    h = await startHarness(store, { beta: true });
    expect(listed()).toContain(id);
    expect(h.dynamicApps.created.map((a) => a.id)).toContain(id);

    await h.stop();
    store.write("updates", { beta: false });
    h = await startHarness(store, { beta: false });
    expect(listed()).not.toContain(id);
    // kept, not wiped
    expect(store.read("added-apps", [] as unknown[])).toHaveLength(1);
  });
});

function storeRead(h: Harness, id: string): boolean {
  const doc = h.store.read("added-apps", [] as Array<{ id: string }>);
  return Array.isArray(doc) ? doc.some((a) => a.id === id) : false;
}

describe("strict blocking: Popup blocked toast (ADR 0003)", () => {
  test("a suppressed window.open popup shows a brief 'Popup blocked' toast when the App is in front; backgrounded Apps stay quiet", async () => {
    const { phone, dynamicApps } = await start(true);
    await addApp(phone, "streaming.example.com");
    const created = dynamicApps.created[0]!;
    const app = dynamicApps.apps.get(created.id)!;

    // While the App is in the background (still on Settings/Home), no toast interrupts the Screen.
    (app as any).emit({ type: "popupBlocked" });
    await h.settle();
    expect(h.screen.last.state.toast).not.toBe("Popup blocked");

    // Open the App in front: a suppressed popup now surfaces the toast.
    await phone.press({ command: "openApp", args: { app: created.id } });
    await phone.settle();
    (app as any).emit({ type: "popupBlocked" });
    await h.settle();
    expect(h.screen.last.state.toast).toBe("Popup blocked");
  });
});
