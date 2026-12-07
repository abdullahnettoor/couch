import type { App } from "../apps/app.ts";
import type { AddedWebAppRecord } from "../apps/added-apps.ts";

/**
 * The dynamic-app port: constructs and tears down Added Web Apps (a Chromium `ElectronWebApp` in
 * production, a fake in tests), and wipes a single App's isolated Chromium partition.
 */
export interface DynamicApps {
  /** Build a first-class `App` for an Added Web App record. */
  createAddedApp(record: AddedWebAppRecord): App;
  /** Clear sign-in & data: wipe only this App's Chromium partition (cookies, storage, cache); the App stays. */
  clearSignInAndData(id: string, partition: string): Promise<void>;
  /** Remove app: tear the App down and delete its partition; the config is removed by the caller. */
  removeApp(id: string, partition: string, app: App | undefined): Promise<void>;
  /**
   * Re-scan (in place, no reload): apply an updated Added Web App record (refreshed site config,
   * settled home origin, name) to the already-running App. Never reloads or restarts it.
   */
  applyAddedApp?(record: AddedWebAppRecord): void;
}

/** Used when no dynamic-app port is wired: Added Web Apps can't be created. */
export const NULL_DYNAMIC_APPS: DynamicApps = {
  createAddedApp(record) {
    throw new Error(`No dynamic-app port to create Added Web App "${record.id}"`);
  },
  async clearSignInAndData() {},
  async removeApp() {},
};
