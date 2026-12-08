import type { AppKey } from "./app.ts";
import type { Store } from "../ports/store.ts";
import type { AppEntry } from "./index.ts";
import type { ProbedSiteConfig } from "../ports/site-probe.ts";
import { DEFAULT_ADDED_TEXT_SIZE } from "../ports/site-probe.ts";
import type { FocusLayout } from "../web/page-focus.ts";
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
  /** The website's home address (settled home origin/address after loading). */
  url: string;
  /** Personal Space id when one applies; partition becomes `persist:<spaceId>:app-<id>`. */
  spaceId?: string;
  /** Persisted probed site config from the deterministic add-time probe (Ticket #89). */
  site?: ProbedSiteConfig;
  /**
   * Where `label` came from. Re-scan may replace a `"fallback"`/`"gate"` title, never a
   * `"user"`-chosen or `"probed"` one. Absent on records written before this field existed.
   */
  labelSource?: AddedLabelSource;
  /** The household manually renamed this App; Re-scan never overwrites its name. */
  renamed?: boolean;
}

/** Provenance of an Added Web App's `label`. */
export type AddedLabelSource = "fallback" | "gate" | "probed" | "user";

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
    ...(isLabelSource(e.labelSource) ? { labelSource: e.labelSource } : {}),
    ...(e.renamed === true ? { renamed: true } : {}),
    ...(parseSite(e.site) ? { site: parseSite(e.site) } : {}),
  };
}

/** Defensively reads a persisted `ProbedSiteConfig`. */
function parseSite(value: unknown): ProbedSiteConfig | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const s = value as Record<string, unknown>;
  const site: ProbedSiteConfig = {};
  if (typeof s.title === "string" && s.title) site.title = s.title;
  if (typeof s.icon === "string" && s.icon) site.icon = s.icon;
  if (typeof s.searchUrlFor === "string" && s.searchUrlFor) site.searchUrlFor = s.searchUrlFor;
  if (typeof s.textSize === "number" && Number.isFinite(s.textSize) && s.textSize > 0)
    site.textSize = s.textSize;
  if (typeof s.hideScrollbars === "boolean") site.hideScrollbars = s.hideScrollbars;
  if (typeof s.backByHistory === "boolean") site.backByHistory = s.backByHistory;
  if (s.gated === true) site.gated = true;
  if (typeof s.focus === "object" && s.focus !== null) {
    const f = s.focus as Record<string, unknown>;
    const focus: NonNullable<ProbedSiteConfig["focus"]> = {};
    if (Array.isArray(f.selectors))
      focus.selectors = f.selectors.filter((x): x is string => typeof x === "string");
    if (typeof f.layout === "object" && f.layout !== null)
      focus.layout = f.layout as Partial<FocusLayout>;
    if (focus.selectors || focus.layout) site.focus = focus;
  }
  return Object.keys(site).length ? site : undefined;
}

function isLabelSource(value: unknown): value is AddedLabelSource {
  return value === "fallback" || value === "gate" || value === "probed" || value === "user";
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

/**
 * A plain web App on its own isolated partition, driven by Couch's generic focus ring + `<video>`
 * layer, merged with the persisted probed site config (Ticket #89; defaults `textSize` 1280,
 * `hideScrollbars`, `backByHistory`).
 */
export function addedWebAppDescription(
  record: AddedWebAppRecord,
  options: { chromeVersion?: string } = {},
): WebAppDescription {
  const home = new URL(record.url);
  const origin = home.origin;
  const homePath = home.pathname;
  const site = record.site;
  const homeKey = titleKey(home.toString());
  const ownOrigin = (candidate: string): boolean => {
    try {
      return new URL(candidate).origin === origin;
    } catch {
      return false;
    }
  };
  const artworkHost = home.hostname.replace(/^www\./i, "");
  return {
    id: record.id,
    url: record.url,
    partition: addedAppPartition(record.id, record.spaceId),
    identity: chromeIdentity(options.chromeVersion ?? DEFAULT_CHROME_VERSION),
    keyCodes: { ...KEY_CODES },
    backByHistory: site?.backByHistory ?? true,
    // Strict blocking, always on for Added Web Apps (ADR 0003): no popups, downloads, or off-origin top-frame redirects.
    refuseDownloads: true,
    strictBlocking: true,
    isOwnOrigin: ownOrigin,
    route: urlRoute((url) => url.origin === origin && url.pathname === homePath),
    preloads: [],
    ...(site?.searchUrlFor ? { search: probedSearch(site.searchUrlFor, record.label) } : {}),
    textSize: { targetWidth: site?.textSize ?? DEFAULT_ADDED_TEXT_SIZE },
    hideScrollbars: site?.hideScrollbars ?? true,
    addons: [],
    enabledAddons: [],
    focus: {
      ...(site?.focus?.selectors ? { selectors: site.focus.selectors } : {}),
      layout: { ...site?.focus?.layout },
    },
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

/** `WebAppDescription.search` from a persisted probed `searchUrlFor` template. */
function probedSearch(template: string, label: string): NonNullable<WebAppDescription["search"]> {
  const prefix = searchPrefix(template);
  return {
    isSearchUrl: (url: string) => (prefix ? url.startsWith(prefix) : false),
    urlFor: (text: string) => template.replace(/%s|\{query\}/g, encodeURIComponent(text)),
    placeholder: `Search ${label}`,
  };
}

/** The fixed part of a search template before the query placeholder. */
function searchPrefix(template: string): string {
  const marker = /%s|\{query\}/.exec(template);
  return marker ? template.slice(0, marker.index) : template;
}

/** The catalog entry for an Added Web App (gated on the Beta channel like all added apps). */
export function addedAppEntry(record: AddedWebAppRecord): AppEntry {
  return {
    id: record.id,
    label: record.label,
    icon: addedAppIcon(record),
    action: `app:open:${record.id}`,
    web: true,
    kind: ADDED_APP_KIND,
  };
}

/** Icon: probed inlined `data:image/...` URI embedded in SVG, else a hostname + coloured badge. */
export function addedAppIcon(record: AddedWebAppRecord): string {
  const icon = record.site?.icon;
  if (icon && /^data:image\//i.test(icon)) return svgImageIcon(icon);
  const host = hostLabel(record.url) || record.label;
  return addedAppBadge(host, host);
}

/** A probed icon URL rendered inside an SVG tile. */
function svgImageIcon(url: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><image href="${escapeXml(url)}" width="256" height="256" preserveAspectRatio="xMidYMid slice"/></svg>`;
}

/** A coloured badge fallback: hostname's first letter on a colour picked deterministically from `seed`. */
export function addedAppBadge(letterSource: string, seed: string): string {
  const letter = escapeXml((letterSource.trim()[0] ?? "?").toUpperCase());
  const color = badgeColor(seed || letterSource);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="48" fill="${color}"/><text x="128" y="172" font-size="150" font-family="system-ui, sans-serif" font-weight="700" text-anchor="middle" fill="#ffffff">${letter}</text></svg>`;
}

/** A stable HSL colour from `seed` (hostname). */
function badgeColor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360}, 55%, 45%)`;
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}
