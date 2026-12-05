import type { PlaybackReport } from "../apps/app.ts";
import { COUCH_BEST_VIDEO, PAGE_MEDIA_LOOKUP } from "./page-media.ts";
import type { TrackList } from "../../shared/protocol.ts";

export type { PlaybackReport };

/** The speeds a plain HTML5 `<video>` offers (its `playbackRate` can be any value; these are the picks). */
export const GENERIC_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/**
 * Page script (an async expression) that finds the page's playing video and the site's
 * media-session title and artwork. `tracks` is an adapter's script (an expression); its answer
 * is added when it works. Artwork is whatever the page names (else the adapter's `artwork` expression; the title likewise from `title` when the media session has none); `composeReport` keeps only the App's own. `active` is an adapter's expression that is false
 * while the App shows no real playback (a home-page preview), so nothing is reported then.
 */
export function playbackProbe(
  options: {
    tracks?: string;
    active?: string;
    ad?: string;
    artwork?: string;
    title?: string;
    id?: string;
    speeds?: number[];
    prompt?: string;
    /** Read a plain HTML5 `<video>`: `playbackRate`, `textTracks`, and the outer-page title/artwork fallback (`h1`, `og:title`, `<title>`, `og:image`) when `navigator.mediaSession` is empty. */
    generic?: boolean;
    /** Add `navigator.mediaSession` + `h1`/`og:title`/`<title>`/`og:image` title/artwork fallback; off for a child frame probed on its own (the outer page answers then). */
    fallback?: boolean;
  } = {},
): string {
  const { tracks, active, ad, artwork, title, id, speeds, prompt, generic, fallback } = options;
  const fallbacks = fallback !== false;
  return `(async () => {
  ${PAGE_MEDIA_LOOKUP}
  ${COUCH_BEST_VIDEO}
  ${active ? `try { if (!(${active})) return undefined; } catch (e) { return undefined; }` : ""}
  var best = couchBestVideo();
  if (!best) best = couchOutsidePlayer();
  if (!best) return undefined;
  var report = {
    position: Math.floor(best.currentTime),
    duration: Math.floor(best.duration),
    paused: !!best.paused,
  };
  if (best.ended) report.ended = true;
  ${speeds?.length ? `report.speed = best.playbackRate || 1; report.speeds = ${JSON.stringify(speeds)};` : ""}
  ${
    fallbacks
      ? `try {
    var meta = navigator.mediaSession && navigator.mediaSession.metadata;
    if (meta) {
      if (meta.title) report.title = String(meta.title);
      var pic = null, size = -1;
      (meta.artwork || []).forEach(function (art) {
        if (!art || typeof art.src !== "string" || art.src.indexOf("https:") !== 0) return;
        var s = parseInt(String(art.sizes || "0").split("x")[0], 10) || 0;
        if (s > size) { pic = art.src; size = s; }
      });
      if (pic) report.artwork = pic;
    }
  } catch (e) {}`
      : ""
  }
  ${ad ? `try { if (${ad}) report.ad = true; } catch (e) {}` : ""}
  ${title ? `if (!report.title) { try { var named = ${title}; if (typeof named === "string" && named) report.title = named; } catch (e) {} }` : ""}
  ${id ? `try { var own_id = ${id}; if (typeof own_id === "string" && own_id) report.id = own_id; } catch (e) {}` : ""}
  ${artwork ? `if (!report.artwork) { try { var own = ${artwork}; if (typeof own === "string") report.artwork = own; } catch (e) {} }` : ""}
  ${prompt ? `try { var p = ${prompt}; if (p && typeof p.label === "string") report.prompt = { id: p.id, label: p.label }; } catch (e) {}` : ""}
  ${tracks ? `try { var t = await (${tracks}); if (t) report.tracks = t; } catch (e) {}` : ""}
  ${
    fallbacks
      ? `
  if (!report.title) { try {
    var h1 = document.querySelector("h1");
    var ogTitle = document.querySelector('meta[property="og:title"], meta[name="og:title"]');
    var t = ((h1 && h1.textContent) || "").trim() || (ogTitle && ogTitle.content) || document.title || "";
    if (t) report.title = String(t).trim();
  } catch (e) {} }
  if (!report.artwork) { try {
    var ogImage = document.querySelector('meta[property="og:image"], meta[name="og:image"]');
    if (ogImage && ogImage.content) { try { report.artwork = new URL(ogImage.content, document.baseURI || location.href).toString(); } catch (e) { report.artwork = ogImage.content; } }
  } catch (e) {} }`
      : ""
  }
  ${
    generic
      ? `
  try { report.speed = best.playbackRate || 1; report.speeds = ${JSON.stringify(GENERIC_SPEEDS)}; } catch (e) {}
  try { report.canSeek = true; } catch (e) {}
  try { report.tracks = { subtitles: couchSubtitles(best), audio: [], canSeek: true }; } catch (e) {}`
      : ""
  }
  return report;
})()`;
}

/** Whether an artwork URL is https on one of the App's own hosts (a listed domain or a subdomain of it). Every Remote fetches it. */
export function ownArtwork(url: string, hosts: string[]): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    return hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** What an adapter's `tracks` script answers; `canSeek: false` says its seek control isn't on the page; `speed` and `speeds` say what its speed control offers. */
export interface TrackReport {
  speed?: number;
  speeds?: number[];
  subtitles: TrackList;
  audio: TrackList;
  canSeek?: boolean;
}

/**
 * The probe's report plus what the adapter adds. The seek bar is live only when the adapter can
 * seek and hasn't said its seek control is missing; otherwise it is read-only and the phone's
 * ±10 s stay on the App's keys.
 */
export function composeReport(
  found: PlaybackReport | undefined,
  tracks: TrackReport | undefined,
  adapterSeeks: boolean,
  artworkHosts: string[] = [],
  /** A plain HTML5 `<video>` needs no adapter: seek, speed and textTracks work. */
  generic = false,
): PlaybackReport | undefined {
  if (!found) return undefined;
  const { tracks: own, artwork, ...rest } = found;
  // `tracks` from the adapter poll wins; a plain page's `textTracks` (read by the probe) fill in.
  const effective = tracks ?? (own as TrackReport | undefined);
  return {
    ...rest,
    ...(artwork && ownArtwork(artwork, artworkHosts) ? { artwork } : {}),
    ...((adapterSeeks && effective?.canSeek !== false) || (generic && !adapterSeeks)
      ? { canSeek: true }
      : {}),
    ...(effective?.speeds?.length
      ? { speed: effective.speed ?? rest.speed ?? 1, speeds: effective.speeds }
      : generic && !adapterSeeks
        ? { speed: rest.speed ?? 1, speeds: GENERIC_SPEEDS }
        : {}),
    ...(effective
      ? { tracks: { subtitles: effective.subtitles ?? [], audio: effective.audio ?? [] } }
      : {}),
  };
}

export function sameReport(a: PlaybackReport | undefined, b: PlaybackReport | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Where a skip of `seconds` lands, for an App that seeks through its adapter; undefined when nothing is playing. */
export function skipTarget(
  report: PlaybackReport | undefined,
  seconds: number,
): number | undefined {
  if (!report) return undefined;
  return Math.min(report.duration, Math.max(0, report.position + seconds));
}
