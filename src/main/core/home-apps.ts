import { RESTART_APP, type AppEntry } from "../apps/index.ts";
import { ADDED_APP_KIND } from "../apps/added-apps.ts";
import type { AppKind } from "../apps/app.ts";
import type { GridItem, View } from "../../shared/protocol.ts";
import type { Store } from "../ports/store.ts";

const KEY = "home.apps";
export const HOME_APP = "home:";
export const SIGN_IN_APP = "app:signin:";
export const PLAYBACK_APP = "app:playback:";
/** Added Web App per-app actions (Settings → Apps → <App>). */
export const RENAME_APP = "app:rename:";
export const CLEAR_DATA_APP = "app:clear-data:";
export const REMOVE_APP = "app:remove:";
export const RESCAN_APP = "app:rescan:";
/** The menu's own focus, kept apart from the list behind it. */
export const APPS_MENU_KEY = "settingsApps:menu";

export interface HomeAppRow {
  id: string;
  label: string;
  icon: string;
  shown: boolean;
  /** A beta App (only listed on the Beta channel); the App list marks it. */
  beta?: true;
  /** `"added"` for an Added Web App; absent or `"built-in"`. */
  kind?: AppKind;
}

interface Stored {
  order: string[];
  hidden: string[];
}

/**
 * Every App in the household's order with whether Home shows it (Store key `home.apps`, the file
 * `home.apps.json`). Startup and Core both read it here, so they always agree:
 * new Apps go last, shown only if they are on by default, unknown ids are dropped, hidden applies only
 * to ids in the stored order, and every App may be hidden.
 */
export function resolveHomeApps(
  store: Store,
  catalog: Array<Pick<AppEntry, "id" | "label" | "icon" | "onByDefault" | "beta" | "kind">>,
): HomeAppRow[] {
  const raw = store.read<Partial<Stored> | null>(KEY, {}) ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  const byId = new Map(catalog.map((k) => [k.id, k]));
  const ids = [...new Set<string>(list(raw.order))].filter((id) => byId.has(id));
  const hidden = new Set(list(raw.hidden).filter((id) => ids.includes(id)));
  const added = new Set<string>();
  for (const k of catalog)
    if (!ids.includes(k.id)) {
      ids.push(k.id);
      added.add(k.id);
    }
  return ids.map((id) => {
    const k = byId.get(id)!;
    return {
      id,
      label: k.label,
      icon: k.icon,
      shown: added.has(id) ? k.onByDefault === true : !hidden.has(id),
      ...(k.beta ? { beta: true as const } : {}),
      ...(k.kind ? { kind: k.kind } : {}),
    };
  });
}

const LIBRARY_VIEWS: View[] = [
  "library",
  "folder",
  "libraryFolders",
  "librarySearch",
  "show",
  "fixMatch",
  "player",
];

/** Whether hiding App `id` must take the Screen Home first: the Library owns its views, a web App owns `app`. */
export function leavesOnHide(id: string, view: View, openApp: string | undefined): boolean {
  if (view === "app") return openApp === id;
  return id === "library" && LIBRARY_VIEWS.includes(view);
}

export interface HomeAppsHost {
  store: Store;
  /** Every App Couch has (injected ones too), in its default order. */
  known(): AppEntry[];
  toast(text: string): void;
  /** An App was hidden: core leaves it first if it is open. */
  hidden(id: string): void;
  changed(): void;
  /** Whether Updates are on the Beta channel; beta Apps are hidden everywhere while they are not. */
  betaChannel(): boolean;
  /** The engine App `id` plays with now, when it offers a choice. */
  /** The engine in use, and why the other can't be used when it can't. */
  playback(id: string): { label: string; unavailable?: string } | undefined;
  /** Whether App `id` offers Sign out (and Copy sign-in from Couch). */
  hasSignIn(id: string): boolean;
  /** Whether App `id` can copy a sign-in from Couch's Chromium engine right now (it holds one). */
  hasCouchCopy(id: string): boolean;
}

/** Which Apps Home shows and in what order; Settings → Apps edits it, through a menu over the list. */
export class HomeApps {
  #h: HomeAppsHost;
  #menu: string | undefined;

  constructor(host: HomeAppsHost) {
    this.#h = host;
  }

  /**
   * The one list of Apps the household can see: every reader (Home, Settings, setup, the Remote, open by id) goes
   * through it, so a beta App is hidden from all of them on the Stable channel.
   */
  rows(): HomeAppRow[] {
    return this.#all()
      .filter((r) => !r.beta || this.#h.betaChannel())
      .filter((r) => r.kind !== ADDED_APP_KIND || this.#h.betaChannel());
  }

  /** Every App, hidden beta ones too: their order and on/off are kept while the channel hides them. */
  #all(): HomeAppRow[] {
    return resolveHomeApps(this.#h.store, this.#h.known());
  }

  /** Whether the household can see App `id` at all (a beta App is not visible on the Stable channel). */
  isVisible(id: string): boolean {
    return this.rows().some((r) => r.id === id);
  }

  isShown(id: string): boolean {
    return this.rows().find((r) => r.id === id)?.shown ?? false;
  }

  /** Home's App ids in order, hidden ones left out. */
  shownIds(): string[] {
    return this.rows()
      .filter((r) => r.shown)
      .map((r) => r.id);
  }

  /** The App whose menu is open over the Apps list. */
  get menuId(): string | undefined {
    return this.#menu;
  }

  openMenu(id: string): void {
    if (!this.rows().some((r) => r.id === id)) return;
    this.#menu = id;
    this.#h.changed();
  }

  closeMenu(): void {
    if (this.#menu === undefined) return;
    this.#menu = undefined;
    this.#h.changed();
  }

  /** Drop an App id from the household's order/hidden (App removed). */
  forget(id: string): void {
    const rows = this.#all().filter((r) => r.id !== id);
    this.#save(rows);
  }

  /** Forgets the menu without a redraw (the view is changing anyway). */
  resetMenu(): void {
    this.#menu = undefined;
  }

  /** The row index of the open menu's App in the list behind it. */
  menuRow(): number {
    return this.rows().findIndex((r) => r.id === this.#menu);
  }

  setShown(id: string, shown: boolean): boolean {
    const rows = this.#all();
    const row = this.rows().find((r) => r.id === id) && rows.find((r) => r.id === id);
    if (!row || row.shown === shown) return !!row;
    row.shown = shown;
    this.#save(rows);
    if (!shown) this.#h.hidden(id);
    this.#h.changed();
    return true;
  }

  move(id: string, by: -1 | 1): void {
    const rows = this.#all();
    const visible = this.rows();
    const at = visible.findIndex((r) => r.id === id);
    const next = visible[at + by];
    if (at < 0 || !next) return;
    const a = rows.findIndex((r) => r.id === id);
    const b = rows.findIndex((r) => r.id === next.id);
    [rows[a], rows[b]] = [rows[b]!, rows[a]!];
    this.#save(rows);
    this.#h.changed();
  }

  #save(rows: HomeAppRow[]): void {
    this.#h.store.write(KEY, {
      order: rows.map((r) => r.id),
      hidden: rows.filter((r) => !r.shown).map((r) => r.id),
    } satisfies Stored);
  }

  /** Settings → Apps: one row per App, in Home order. */
  grid(open: (id: string) => string): GridItem[] {
    return this.rows().map((r, i) => ({
      id: r.id,
      r: i,
      c: 0,
      label: r.label,
      action: open(r.id),
      ...(i === 0 ? { initial: true } : {}),
    }));
  }

  /** The open menu: show or hide, the two moves, then Restart (web), Add-ons, and Added Web App actions. */
  menuGrid(): GridItem[] {
    const id = this.#menu ?? "";
    const entry = this.#h.known().find((e) => e.id === id);
    const shown = this.isShown(id);
    const playback = this.#h.playback(id);
    const items: Array<Omit<GridItem, "r" | "c">> = [
      {
        id: "home-toggle",
        label: shown ? "Hide from Home" : "Show on Home",
        action: `${HOME_APP}${shown ? "hide" : "show"}:${id}`,
      },
      { id: "home-up", label: "Move up", action: `${HOME_APP}move:-1:${id}` },
      { id: "home-down", label: "Move down", action: `${HOME_APP}move:1:${id}` },
      ...(entry?.web
        ? [{ id: "restart", label: `Restart ${entry.label}`, action: `${RESTART_APP}${entry.id}` }]
        : []),
      ...(playback
        ? [
            {
              id: "playback",
              label: `Playback: ${playback.label}${playback.unavailable ? ` · ${playback.unavailable}` : ""}`,
              action: `${PLAYBACK_APP}${id}`,
            },
          ]
        : []),
      ...(this.#h.hasSignIn(id)
        ? [
            ...(this.#h.hasCouchCopy(id)
              ? [
                  {
                    id: "sign-in-couch",
                    label: "Copy sign-in from Couch",
                    action: `${SIGN_IN_APP}couch:${id}`,
                  },
                ]
              : []),
            { id: "sign-in-out", label: "Sign out", action: `${SIGN_IN_APP}out:${id}` },
          ]
        : []),
      ...(entry?.addons ? [{ id: "addons", label: "Add-ons", action: "settings:addons" }] : []),
      ...(entry?.kind === ADDED_APP_KIND
        ? [
            { id: "rename", label: "Rename", action: `${RENAME_APP}${id}` },
            { id: "rescan", label: "Re-scan", action: `${RESCAN_APP}${id}` },
            { id: "clear-data", label: "Clear sign-in & data", action: `${CLEAR_DATA_APP}${id}` },
            { id: "remove", label: "Remove app", action: `${REMOVE_APP}${id}` },
          ]
        : []),
    ];
    return items.map((item, r) => ({ ...item, r, c: 0, ...(r === 0 ? { initial: true } : {}) }));
  }

  action(action: string): boolean {
    if (!action.startsWith(HOME_APP)) return false;
    const [verb, ...rest] = action.slice(HOME_APP.length).split(":");
    if (verb === "show" || verb === "hide") this.setShown(rest[0] ?? "", verb === "show");
    else if (verb === "move") this.move(rest[1] ?? "", rest[0] === "-1" ? -1 : 1);
    else return false;
    return true;
  }
}
