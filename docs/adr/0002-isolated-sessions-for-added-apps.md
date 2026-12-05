---
status: accepted
---

# Per-App isolated Chromium partitions for Added Web Apps

Each Added Web App runs in Chromium (`ElectronWebApp`) with its own isolated persistent partition (`persist:app-<id>`) rather than sharing a single session across all household-added sites. In Couch, `ElectronWebApp` attaches `SessionPreloads`, user-agent identity, `RequestHooks`, and Electron's single permission handler directly onto the `Session` object, so sharing one session across Apps with distinct `FocusLayout` and `isOwnOrigin` rules would cause preloads and permissions to collide.

## Considered Options

- **One shared Chromium session across all Added Web Apps**: Would let sites share SSO cookies, but breaks per-App `SessionPreloads` and permission isolation and means clearing data or removing one App signs out all others.

## Consequences

- **Clear sign-in & data** and **Remove app** cleanly delete only that App's cookies and partition data without affecting other Apps.
- If **Personal Spaces** are introduced later, partitions extend naturally to space-scoped names (`persist:<spaceId>:app-<id>`) without refactoring `ElectronWebApp`'s session model.
- Added Web Apps start Chromium-only (no WebKit engine option for v1).
