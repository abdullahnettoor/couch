---
status: accepted
---

# Deterministic local probe and in-place Re-scan for Added Web Apps

When adding a Web App from a URL, Couch runs a single-load deterministic local probe (via a hidden Chromium view, ~8–10 s timeout) to extract identity/icon, search hooks, and D-pad focus layout hints into a persisted config, then drives the site with Couch's generic focus ring and `<video>` layer—paired with an in-place **Re-scan** action in **Quick settings** and **Settings → Apps**. This keeps Couch offline-capable and free of external LLM/API-key dependencies while still handling landing portals, rotating mirrors, and interactive Cloudflare/sign-in gates cleanly.

## Considered Options

- **LLM-assisted DOM synthesis**: Requires an external model/API key and fails or stalls on gated sites (`netmirror.gg` → `net11.cc/verify2`) until a human passes the check.
- **Zero pre-scan**: Misses horizontal card-row hints, `role="button"` / `data-navigation-href` cards, and search routing (`searchUrlFor`), degrading D-pad ergonomics on first launch.

## Consequences

- Sites behind interactive anti-bot or sign-in walls are still saveable at add-time; after the household verifies or signs in on the Screen, **Re-scan** refreshes focus, search, and settled home origin in place without reloading or overwriting a user-edited name.
- Runtime focus selection in `page-focus.ts` must recognize `[role="button"][tabindex="0"]` / `[data-navigation-href]` / `a[onclick]` targets (ignoring inner `tabindex="-1"` duplicates) and stay active over non-fullscreen players, hiding automatically only in DOM fullscreen.
