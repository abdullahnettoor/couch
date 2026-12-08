import type { FocusLayout } from "../web/page-focus.ts";

/**
 * The SiteProbe port (spec #86, Ticket #89): a deterministic single-load local probe of an added
 * site — hidden Chromium view, ~8–10 s timeout, no LLM/API key. Never rejects.
 */
export interface SiteProbeResult {
  /** The page's title, when known. */
  title?: string;
  /** A web app manifest name (or short name), when known; wins over `title` for the App's name. */
  name?: string;
  /** An icon URL, when known (manifest icon, apple-touch-icon, link icon; absolute). */
  icon?: string;
  /** The settled home origin/address after loading, when it differs from what was typed. */
  homeUrl?: string;
  /** The site presented an interactive anti-bot or sign-in wall (still saveable). */
  gated?: boolean;
  /** The probe couldn't load the site at all (still saveable with defaults). */
  failed?: boolean;
  /**
   * Search input/URL detection: a search URL template for typed search; `%s` (or `{query}`) is
   * replaced with the URL-encoded query. Persisted as `searchUrlFor`; drives `WebAppDescription.search`.
   */
  searchUrlFor?: string;
  /** Horizontal rail / modal / layout hints; default `textSize` 1280. */
  textSize?: number;
  hideScrollbars?: boolean;
  backByHistory?: boolean;
  /** Couch's generic focus-ring hints for this site (`FocusLayout`, extra selectors). */
  focus?: { selectors?: string[]; layout?: Partial<FocusLayout> };
}

/** The persisted subset of a `SiteProbeResult` kept on an Added Web App record. */
export interface ProbedSiteConfig {
  title?: string;
  icon?: string;
  searchUrlFor?: string;
  textSize?: number;
  hideScrollbars?: boolean;
  backByHistory?: boolean;
  focus?: { selectors?: string[]; layout?: Partial<FocusLayout> };
  gated?: boolean;
}

export interface SiteProbe {
  /** Single-load deterministic probe of `url`; never rejects. */
  probe(url: string): Promise<SiteProbeResult>;
  /** Fetch a remote icon URL and inline it as a `data:image/...` URI; never rejects. */
  fetchIcon?(url: string): Promise<string | undefined>;
}

/** Default `textSize.targetWidth` for Added Web Apps. */
export const DEFAULT_ADDED_TEXT_SIZE = 1280;

/** Maps a `SiteProbeResult` to the persisted `ProbedSiteConfig` (defensive; only known good fields). */
export function siteConfigFromProbe(result: SiteProbeResult | undefined): ProbedSiteConfig {
  if (!result || result.failed) return {};
  const site: ProbedSiteConfig = {};
  const title = cleanString(result.title);
  if (title) site.title = title;
  const icon = cleanString(result.icon);
  if (icon) site.icon = icon;
  const searchUrlFor = cleanString(result.searchUrlFor);
  if (searchUrlFor) site.searchUrlFor = searchUrlFor;
  if (isFinitePositive(result.textSize)) site.textSize = Math.round(result.textSize);
  if (typeof result.hideScrollbars === "boolean") site.hideScrollbars = result.hideScrollbars;
  if (typeof result.backByHistory === "boolean") site.backByHistory = result.backByHistory;
  if (result.focus) site.focus = sanitizeFocus(result.focus);
  if (result.gated === true) site.gated = true;
  return site;
}

function cleanString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function sanitizeFocus(focus: NonNullable<SiteProbeResult["focus"]>): ProbedSiteConfig["focus"] {
  const out: NonNullable<ProbedSiteConfig["focus"]> = {};
  if (Array.isArray(focus.selectors)) {
    const selectors = focus.selectors.filter(
      (s): s is string => typeof s === "string" && !!s.trim(),
    );
    if (selectors.length) out.selectors = selectors;
  }
  if (focus.layout && typeof focus.layout === "object") out.layout = { ...focus.layout };
  return out;
}

/** A no-op probe: nothing is fetched; nothing is learned. */
export const NULL_SITE_PROBE: SiteProbe = {
  async probe() {
    return {};
  },
};
