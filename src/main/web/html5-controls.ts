/**
 * Generic HTML5 `<video>` controls for a web App with no `PlaybackAdapter` (and as a fallback when its
 * adapter lacks a hook): seek (`currentTime`), `playbackRate` speed and `textTracks` subtitles. Each
 * script is an expression that finds the App's best video in *its own frame* — so it works inside a
 * cross-origin child `<iframe>`, where Couch can't reach in but can run a script in the frame — and
 * does nothing when the frame has no playing video. Returns `true` when it acted. (Play/pause uses
 * the shared media key / `MEDIA_TOGGLE_SCRIPT`.)
 */
import { COUCH_BEST_VIDEO, PAGE_MEDIA_LOOKUP } from "./page-media.ts";
import type { TrackKind } from "../../shared/protocol.ts";

const WRAP = (body: string): string => `(function () {
  ${PAGE_MEDIA_LOOKUP}
  ${COUCH_BEST_VIDEO}
  try {
    var v = couchBestVideo();
    if (!v) return false;
    ${body}
  } catch (e) { return false; }
})()`;

/** Jumps to `seconds` (clamped inside the video) via `currentTime`. */
export function html5SeekScript(seconds: number): string {
  const at = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return WRAP(`
    var at = ${at};
    var d = v.duration;
    v.currentTime = isFinite(d) && d > 0 ? Math.min(at, d) : at;
    return true;
  `);
}

/** Sets `playbackRate`. */
export function html5SetSpeedScript(speed: number): string {
  const rate = Number.isFinite(speed) && speed > 0 ? speed : 1;
  return WRAP(`v.playbackRate = ${rate}; return true;`);
}

/** `setTrack("subtitles", id)`: shows that `textTracks` entry, `"off"` disables subtitles; audio uses `audioTracks`. */
export function html5SetTrackScript(kind: TrackKind, id: string): string {
  if (kind === "audio") {
    return WRAP(`
      var tracks = v.audioTracks;
      if (!tracks) return false;
      for (var i = 0; i < tracks.length; i++) { try { tracks[i].enabled = couchTrackId(tracks[i], i) === ${JSON.stringify(id)}; } catch (e) {} }
      return true;
    `);
  }
  return WRAP(`
    var tracks = v.textTracks;
    if (!tracks) return false;
    for (var i = 0; i < tracks.length; i++) {
      var t = tracks[i];
      var kind = t.kind || '';
      if (kind !== 'subtitles' && kind !== 'captions') continue;
      try { t.mode = (${JSON.stringify(id)} !== 'off' && couchTrackId(t, i) === ${JSON.stringify(id)}) ? 'showing' : 'disabled'; } catch (e) {}
    }
    return true;
  `);
}
