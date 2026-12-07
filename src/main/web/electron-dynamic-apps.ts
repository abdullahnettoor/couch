import { app, session, type BrowserWindow } from "electron";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { App } from "../apps/app.ts";
import { AddedWebApp } from "../apps/added-web-app.ts";
import { addedWebAppDescription, type AddedWebAppRecord } from "../apps/added-apps.ts";
import type { DynamicApps } from "../ports/dynamic-apps.ts";
import type { Clock } from "../ports/clock.ts";
import type { IdleUnloader } from "./idle-unload.ts";
import { ElectronWebApp } from "./electron-web-app.ts";

/**
 * Production dynamic-app port: each Added Web App is a Chromium `ElectronWebApp` on its own
 * isolated persistent partition (`persist:app-<id>`); wiping/removing clears only that partition.
 */
export class ElectronDynamicApps implements DynamicApps {
  #win: BrowserWindow;
  #unloader: IdleUnloader | undefined;
  #clock: Clock;
  #chromeVersion: string | undefined;
  /** Constructed hosts, by app id, so removal can dispose them. */
  #hosts = new Map<string, ElectronWebApp>();
  /** Constructed `AddedWebApp` wrappers, by app id, for in-place Re-scan updates. */
  #apps = new Map<string, AddedWebApp>();

  constructor(
    win: BrowserWindow,
    clock: Clock,
    options: { unloader?: IdleUnloader; chromeVersion?: string } = {},
  ) {
    this.#win = win;
    this.#clock = clock;
    this.#unloader = options.unloader;
    this.#chromeVersion = options.chromeVersion;
  }

  createAddedApp(record: AddedWebAppRecord): App {
    const desc = addedWebAppDescription(record, { chromeVersion: this.#chromeVersion });
    const host = new ElectronWebApp(
      desc,
      this.#win,
      this.#unloader?.track(`app:${record.id}`, () => host.unload()),
    );
    this.#hosts.set(record.id, host);
    const app = new AddedWebApp(host, record.id, record.label, this.#clock, {
      searchUrlFor: record.site?.searchUrlFor,
    });
    this.#apps.set(record.id, app);
    return app;
  }

  /** Re-scan in place (no reload): refresh the running App's site config + settled home + name. */
  applyAddedApp(record: AddedWebAppRecord): void {
    const desc = addedWebAppDescription(record, { chromeVersion: this.#chromeVersion });
    this.#hosts.get(record.id)?.applySite(desc);
    this.#apps.get(record.id)?.applyRecord(record);
  }

  async clearSignInAndData(_id: string, partition: string): Promise<void> {
    const ses = session.fromPartition(partition);
    await ses.clearStorageData().catch(() => {});
    await ses.clearCache().catch(() => {});
    await ses.clearAuthCache().catch(() => {});
    await ses.flushStorageData();
  }

  async removeApp(id: string, partition: string, _app: App | undefined): Promise<void> {
    const host = this.#hosts.get(id);
    this.#hosts.delete(id);
    this.#apps.delete(id);
    try {
      host?.dispose();
    } catch {
      /* already gone */
    }
    const ses = session.fromPartition(partition);
    await ses.clearStorageData().catch(() => {});
    await ses.clearCache().catch(() => {});
    await ses.clearAuthCache().catch(() => {});
    await ses.flushStorageData();
    // remove the on-disk Chromium partition folder, best-effort
    try {
      const name = partition.startsWith("persist:")
        ? partition.slice("persist:".length)
        : partition;
      rmSync(join(app.getPath("userData"), "Partitions", name), { recursive: true, force: true });
    } catch {
      /* nothing on disk */
    }
  }
}
