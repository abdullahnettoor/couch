---
status: accepted
---

# Frame-level video probing and strict popup blocking for Added Web Apps

Added Web Apps probe HTML5 `<video>` elements across child `<iframe>`s (`webFrameMain.framesInSubtree` / frame preloads) with an outer-page DOM fallback (`h1`, `og:title`, `<title>`, `og:image`) for `Now Playing` when `navigator.mediaSession` is empty, while strictly denying all `window.open` popups (`action: 'deny'`), downloads (`refuseDownloads`), and top-frame off-origin ad redirects. Real-world streaming sites (`7movies.ws`) embed `<video>` inside cross-origin player iframes (`embed.vidrift.net`) without populating `mediaSession` and aggressively trigger ad scripts and popup gates.

## Considered Options

- **Main-frame-only `<video>` probing**: Leaves `Now Playing` and `Continue watching` blind on iframe-embedded players.
- **Spoofing `window.open` with a fake window stub**: Needed only by ad-gated third-party mirrors (`enforcePopupGate`) and risks fragile anti-bypass escalation or hidden background ad loads.

## Consequences

- `Now Playing` (play/pause, `currentTime` seek, `playbackRate` speed, `textTracks` subtitles) works across embedded iframe players, and **Continue watching** records playback when the watch URL differs from the App's home URL.
- Popup-gated third-party mirror hosts that abort when `window.open` returns `null` will not play; Couch surfaces a brief _"Popup blocked"_ toast so the household knows to switch servers/mirrors.
