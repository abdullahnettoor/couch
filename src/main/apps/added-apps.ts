import type { AppKey } from "./app.ts";
import type { Store } from "../ports/store.ts";
import type { AppEntry } from "./index.ts";
import { chromeIdentity } from "../web/chrome-identity.ts";
import { urlRoute } from "../web/url-route.ts";
import type { WebAppDescription } from "../web/web-app.ts";
import { titleKey } from "../web/resume-url.ts";

/** Store document (JSON) holding the household's Added Web Apps, key `added-apps`. */
export const ADDED_APPS_KEY = "added-apps";

/** `kind` marker for an Added Web App (not a built-in). */
export const ADDED_APP_KIND = "added" as const;

/**
 * A persisted Added Web App: a streaming website the household added by URL in Settings → Apps → Add app.
 * Its Chromium session lives in its own isolated partition (`persist:app-<id>`); `kind` tells it apart
 * from built-ins. `spaceId`, when Personal Spaces arrive, extends the partition to `persist:<spaceId>:app-<id>`.
 */
export interface AddedWebAppRecord {
  /** Stable id (unique among Apps); partition `persist:app-<id>`. */
  id: string;
  /** `"added"`: not a built-in. */
  kind: typeof ADDED_APP_KIND;
  /** The household-chosen name (Rename edits it); the site's host when added. */
  label: string;
  /** The website's home address. */
  url: string;
  /** Personal Space id when one applies; partition becomes `persist:<spaceId>:app-<id>`. */
  spaceId?: string;
}

/** The Chromium partition for an Added Web App: `persist:app-<id>`, composable to `persist:<spaceId>:app-<id>`. */
export function addedAppPartition(id: string, spaceId?: string): string {
  return spaceId ? `persist:${spaceId}:app-${id}` : `persist:app-${id}`;
}

/** Reads the persisted Added Web Apps (defensive: corrupt entries dropped). */
export function readAddedWebApps(store: Store): AddedWebAppRecord[] {
  const raw = store.read<unknown>(ADDED_APPS_KEY, []);
  if (!Array.isArray(raw)) return [];
  const out: AddedWebAppRecord[] = [];
  for (const entry of raw) {
    const rec = parseRecord(entry);
    if (rec && !out.some((o) => o.id === rec.id)) out.push(rec);
  }
  return out;
}

export function writeAddedWebApps(store: Store, apps: AddedWebAppRecord[]): void {
  store.write(ADDED_APPS_KEY, apps);
}

function parseRecord(entry: unknown): AddedWebAppRecord | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const e = entry as Record<string, unknown>;
  if (typeof e.id !== "string" || !e.id) return undefined;
  if (typeof e.url !== "string" || !e.url) return undefined;
  const label = typeof e.label === "string" && e.label ? e.label : hostLabel(e.url);
  return {
    id: e.id,
    kind: ADDED_APP_KIND,
    label,
    url: e.url,
    ...(typeof e.spaceId === "string" && e.spaceId ? { spaceId: e.spaceId } : {}),
  };
}

/** The default name for an added site: its host, without `www.`. */
export function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "") || url;
  } catch {
    return url;
  }
}

/**
 * Normalizes what was typed: a bare host gets `https://`, trailing whitespace is dropped. `http`/`https`
 * are accepted; nothing else. Returns undefined when it isn't a usable web address.
 */
export function normalizeAddedWebAppUrl(raw: string): string | undefined {
  let s = raw.trim();
  if (!s) return undefined;
  // A scheme separator means the scheme must be http(s); anything else isn't a web address.
  if (/:\/\//.test(s)) {
    const scheme = s.slice(0, s.indexOf("://")).toLowerCase();
    if (scheme !== "http" && scheme !== "https") return undefined;
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) {
    // `scheme:` that isn't `scheme://` (e.g. `javascript:`, `data:`, `mailto:`) isn't a web address.
    return undefined;
  } else {
    s = `https://${s}`;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    if (!u.hostname) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

/** A fresh id for a new Added Web App: host-derived, unique against `taken`. */
export function addedAppId(url: string, taken: Iterable<string>): string {
  const base =
    hostLabel(url)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "app";
  const used = new Set(taken);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Chrome version fallback when the host doesn't provide one. */
const DEFAULT_CHROME_VERSION = process.versions.chrome ?? "0.0.0.0";

const KEY_CODES: Record<AppKey, string> = {
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  ok: "Return",
  back: "Escape",
};

/** Chromium defaults for an Added Web App's page (no site probing yet): plain web, own-origin, scrollbars hidden. */
export function addedWebAppDescription(
  record: AddedWebAppRecord,
  options: { chromeVersion?: string } = {},
): WebAppDescription {
  const home = new URL(record.url);
  const origin = home.origin;
  const homePath = home.pathname;
  const homeKey = titleKey(home.toString());
  const ownOrigin = (candidate: string): boolean => candidate === origin;
  const artworkHost = home.hostname.replace(/^www\./i, "");
  return {
    id: record.id,
    url: record.url,
    partition: addedAppPartition(record.id, record.spaceId),
    identity: chromeIdentity(options.chromeVersion ?? DEFAULT_CHROME_VERSION),
    keyCodes: { ...KEY_CODES },
    backByHistory: true,
    isOwnOrigin: ownOrigin,
    route: urlRoute((url) => url.origin === origin && url.pathname === homePath),
    preloads: [],
    textSize: { targetWidth: 1280 },
    hideScrollbars: true,
    addons: [],
    enabledAddons: [],
    focus: { layout: {} },
    // Now Playing artwork from the App's own host is allowed (`og:image`, media session, …).
    artworkHosts: [artworkHost],
    /**
     * Continue watching: a playing page on a watch address distinct from the App's home URL reopens
     * there. Own https origin only; home itself and non-https are not watch addresses. `t=` time is
     * dropped (`titleKey`); Couch keeps its own position.
     */
    resume: (url, _position) => {
      try {
        const u = new URL(url);
        if (u.protocol !== "https:") return undefined;
        if (!ownOrigin(u.origin)) return undefined;
        const key = titleKey(u.toString());
        // A home-screen preview, or the home URL itself, is not a distinct watch address.
        if (
          key === homeKey ||
          (u.origin === origin && u.pathname === homePath && !u.search && !u.hash)
        )
          return undefined;
        return key;
      } catch {
        return undefined;
      }
    },
  };
}

/** The catalog entry for an Added Web App (no built-in badge; gated on the Beta channel like all added apps). */
export function addedAppEntry(record: AddedWebAppRecord): AppEntry {
  return {
    id: record.id,
    label: record.label,
    icon: "",
    action: `app:open:${record.id}`,
    web: true,
    kind: ADDED_APP_KIND,
  };
}
