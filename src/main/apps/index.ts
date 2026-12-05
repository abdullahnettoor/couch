import { iconSvg } from "../../shared/icons.ts";
import type { AppKind } from "./app.ts";
import { BITCHORD_MARK } from "./bitchord/icon.ts";
import { NETFLIX_MARK } from "./netflix/icon.ts";
import { YOUTUBE_MARK } from "./youtube/icon.ts";

/** One App on Home: what the tile shows and what OK on it does. Pure data, safe for the renderer. */
export interface AppEntry {
  id: string;
  label: string;
  /** The tile's icon, as SVG markup. */
  icon: string;
  action: string;
  /** A web App core hands the Screen to; false for a built-in that opens one of Couch's own views. */
  web: boolean;
  /** The App has add-ons, listed on its settings page. */
  addons?: boolean;
  /** Switched on for a fresh install (and when added by an update). An App that doesn't say so starts off. */
  onByDefault?: boolean;
  /** A beta App: listed, shown and openable only while Updates are on the Beta channel. Remove this to release it to everyone. */
  beta?: boolean;
  /** `"added"` for an Added Web App (not a built-in); absent or `"built-in"`. */
  kind?: AppKind;
}

/** The Apps on Home, in order. Each ticket adding an App adds its entry here. */
export const APP_ENTRIES: AppEntry[] = [
  {
    id: "youtube",
    label: "YouTube",
    icon: YOUTUBE_MARK,
    action: "app:open:youtube",
    web: true,
    addons: true,
    onByDefault: true,
  },
  {
    id: "netflix",
    label: "Netflix",
    icon: NETFLIX_MARK,
    action: "app:open:netflix",
    web: true,
    onByDefault: true,
  },
  {
    id: "library",
    label: "Library",
    icon: iconSvg("folder"),
    action: "open:library",
    web: false,
    onByDefault: true,
  },
  {
    id: "bitchord",
    label: "BitChord",
    icon: BITCHORD_MARK,
    action: "app:open:bitchord",
    web: true,
    beta: true,
  },
];

export const OPEN_APP = "app:open:";
export const RESTART_APP = "app:restart:";

export function appEntry(id: string | undefined): AppEntry | undefined {
  return APP_ENTRIES.find((e) => e.id === id);
}
