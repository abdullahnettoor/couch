import type { PromptId, TrackKind } from "../../shared/protocol.ts";
import type { YouTubeEvent, YouTubeKey } from "../ports/youtube.ts";
import { BACK_QUERY, backAction, typeIntoFieldScript } from "./page-focus.ts";
import {
  composeReport,
  playbackProbe,
  sameReport,
  skipTarget,
  type PlaybackReport,
  type TrackReport,
} from "./playback.ts";
import { titleKey } from "./resume-url.ts";
import { seekPlan } from "./seek-plan.ts";
import type { WebAppDescription } from "./web-app.ts";
import { html5SeekScript, html5SetSpeedScript, html5SetTrackScript } from "./html5-controls.ts";
import { searchBarScript } from "./web-hud.ts";

const TRACKS_EVERY_MS = 2000;
export const POLL_MS = 400;

/** What a web-App host's engine (Chromium's `WebContents`, a native `WKWebView`) gives the shared logic. */
export interface HostEngine {
  /** Runs a script in the App's page; rejects when it throws. */
  run(script: string): Promise<unknown>;
  /** A native key press (down, then up) of this key code of the description. */
  press(keyCode: string): void;
  /** History back in the page; only called once `canGoBack` said yes. */
  goBack(): void;
  /** Whether history back has a page of the App's to go to (not the engine's blank start). */
  canGoBack(): Promise<boolean>;
  /** The address the page is at. */
  url(): string;
  load(url: string): void;
  /** Gives the page keyboard focus. */
  focus(): void;
  visible(): boolean;
  /**
   * Runs `script` in every frame of the page (the main frame and its children in `framesInSubtree`,
   * cross-origin included), resolving with each frame's answer (undefined when it throws). Absent
   * when the engine can't reach child frames; `WebHostCore` then probes/controls the main frame only.
   */
  runFrames?(script: string): Promise<unknown[]>;
}

/**
 * What every web-App host does the same way whatever engine draws the page: route handling, playback
 * polling, the adapter's commands, seeking, Back and search. Input capture and the view's lifecycle stay
 * in the engine-specific host, which composes one of these.
 */
/** A same-document search that hasn't changed the address within this long is loaded instead. */
const SAME_DOCUMENT_ROUTE_MS = 1500;
/** How often the page is asked whether it has drawn the search, meanwhile. */
const ROUTE_ASK_MS = 150;

/** A search of Couch's own starts the page's highlight over, even where the address stays the same. */
const RESET_FOCUS_SCRIPT = `window.__couchResetFocus&&window.__couchResetFocus()`;

const BLUR_ACTIVE_SCRIPT = `(function(){try{var e=document.activeElement;if(e&&e.blur)e.blur()}catch(x){}})()`;

/** A child frame's video report plus the outer page's title/artwork when it names none. */
function mergeOuter(
  child: PlaybackReport,
  outer: { title?: string; artwork?: string },
): PlaybackReport {
  return {
    ...child,
    ...(child.title ? {} : outer.title ? { title: outer.title } : {}),
    ...(child.artwork ? {} : outer.artwork ? { artwork: outer.artwork } : {}),
  };
}

/** Runs in the main frame: media-session title/artwork, else `h1`, `og:title`, `<title>`, `og:image`. */
export const OUTER_PAGE_SCRIPT = `(function () {
  var out = {};
  try {
    var meta = navigator.mediaSession && navigator.mediaSession.metadata;
    if (meta && meta.title) out.title = String(meta.title);
    if (meta && meta.artwork && meta.artwork.length) {
      var pic = null, size = -1;
      meta.artwork.forEach(function (art) {
        if (!art || typeof art.src !== "string" || art.src.indexOf("https:") !== 0) return;
        var s = parseInt(String(art.sizes || "0").split("x")[0], 10) || 0;
        if (s > size) { pic = art.src; size = s; }
      });
      if (pic) out.artwork = pic;
    }
  } catch (e) {}
  if (!out.title) { try {
    var h1 = document.querySelector("h1");
    var ogTitle = document.querySelector('meta[property="og:title"], meta[name="og:title"]');
    var t = ((h1 && h1.textContent) || "").trim() || (ogTitle && ogTitle.content) || document.title || "";
    if (t) out.title = String(t).trim();
  } catch (e) {} }
  if (!out.artwork) { try {
    var ogImage = document.querySelector('meta[property="og:image"], meta[name="og:image"]');
    if (ogImage && ogImage.content) { try { out.artwork = new URL(ogImage.content, document.baseURI || location.href).toString(); } catch (e) { out.artwork = ogImage.content; } }
  } catch (e) {} }
  return out;
})()`;

export class WebHostCore {
  #desc: WebAppDescription;
  #engine: HostEngine;
  #emit: (event: YouTubeEvent) => void;
  #pollsRoute: boolean;
  #page: unknown;
  #routes: ReturnType<WebAppDescription["route"]["tracker"]>;
  #report: PlaybackReport | undefined;
  #probing = false;
  #tracks: TrackReport | undefined;
  #tracksAt = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #inSearch = false;
  #routeTimer: ReturnType<typeof setTimeout> | undefined;
  #skipTimer: ReturnType<typeof setTimeout> | undefined;
  #searchTimer: ReturnType<typeof setTimeout> | undefined;
  #lastSkipAt = 0;
  /** An address asked for before the page's first load: that load goes there instead of home. */
  #startUrl: string | undefined;
  /** A Continue open is on its way: until the page has loaded, navigation off the App's own sites is cancelled. */
  #pendingOpen = false;
  #homeTimer: ReturnType<typeof setTimeout> | undefined;
  /** The page is at the App's home, as its route last said. */
  #atHome = true;
  /** Back loaded the App's home; until the page reports where it is, another Back does nothing. */
  #loadingHome = false;
  #guard: (on: boolean) => void;

  /** `pollsRoute`: ask the page for its state every tick (otherwise the engine pushes it with `setPage`). */
  constructor(
    desc: WebAppDescription,
    engine: HostEngine,
    emit: (event: YouTubeEvent) => void,
    options: { pollsRoute: boolean; guard?: (on: boolean) => void },
  ) {
    this.#guard = options.guard ?? (() => {});
    this.#desc = desc;
    this.#engine = engine;
    this.#emit = emit;
    this.#pollsRoute = options.pollsRoute;
    this.#page = desc.route.idle;
    this.#routes = desc.route.tracker();
  }

  /** The App's own page state (from its route script), as the engine learns it. */
  setPage(page: unknown): void {
    this.#page = page ?? this.#desc.route.idle;
  }

  /**
   * Re-scan in place (no reload): swap in a refreshed description — focus hints, search, settled
   * home origin — keeping the loaded page. Route tracking restarts from the current page.
   */
  applySite(desc: WebAppDescription): void {
    this.#desc = desc;
    this.#page = desc.route.idle;
    this.#routes = desc.route.tracker();
  }

  /** Tells the core whether the App is on its home screen (a Short keeps Home's URL, so the page state is part of it). */
  syncRoute(url: string): void {
    const route = this.#routes.update(url, this.#page);
    if (!route) return;
    this.#atHome = route.home;
    this.#loadingHome = false;
    this.#emit({ type: "route", ...route });
  }

  /** The page went to `url` (a navigation or a route report): the route, and arriving at search. */
  navigated(url: string): void {
    if (!url.startsWith("https:")) return;
    this.syncRoute(url);
    const searching = this.#desc.search?.isSearchUrl(url) ?? false;
    const entering = searching && !this.#inSearch;
    this.#inSearch = searching;
    // Only arriving at search counts; Couch's own query updates also change the route.
    if (entering) {
      clearTimeout(this.#searchTimer);
      this.#searchTimer = setTimeout(() => this.#emit({ type: "searchOpened" }), 400);
    }
  }

  /**
   * Opens the App at `url`, which must be one of the addresses the description's `resume` hook builds (its title's
   * canonical address, with or without the time); anything else is refused. With the page not loaded yet, its first
   * load goes there (see `firstUrl`); otherwise the page navigates now. Until the page has loaded, `allowNavigation`
   * cancels any move off the App's own sites.
   */
  openAt(url: string, loadIssued: boolean): void {
    if (!this.#isResumeAddress(url)) return;
    this.#setPending(true);
    if (loadIssued) this.#engine.load(url);
    else this.#startUrl = url;
  }

  #isResumeAddress(url: string): boolean {
    if (!this.#isOwnPage(url)) return false;
    const built = this.#desc.resume?.(url, 0);
    return built !== undefined && titleKey(built) === titleKey(url);
  }

  #setPending(on: boolean): void {
    if (this.#pendingOpen === on) return;
    this.#pendingOpen = on;
    this.#guard(on);
  }

  /** The page finished loading: a Continue open that was on its way has arrived. */
  openSettled(): void {
    this.#setPending(false);
  }

  /**
   * The engine asks before the page's top frame goes to `url` (a link, a script or a redirect).
   * - The App's own https pages always pass.
   * - While a Continue open is pending, anything off the App's own sites is cancelled, the App is back at its home
   *   with a `blocked` event for core to say so, and the page reloads home.
   * - Strict blocking (Added Web Apps; always on; ADR 0003): a top-frame move off the App's own https sites
   *   (an off-origin ad redirect, data:, javascript:, another host, plain http) is cancelled. Nothing is loaded
   *   in its place; no popup/window spoofing happens.
   * - Otherwise everything passes.
   */
  allowNavigation(url: string): boolean {
    const own = this.#isOwnPage(url);
    if (!this.#pendingOpen) {
      // Strict added apps: an off-origin top-frame move (an ad redirect) is cancelled, nothing else changes.
      if (!this.#desc.strictBlocking || own) return true;
      return false;
    }
    if (own) return true;
    this.#setPending(false);
    this.#startUrl = undefined;
    // After the engine has cancelled this navigation: loading in its middle could be cancelled with it.
    clearTimeout(this.#homeTimer);
    this.#homeTimer = setTimeout(() => this.#engine.load(this.#desc.url), 0);
    this.#emit({ type: "blocked" });
    return false;
  }

  #isOwnPage(url: string): boolean {
    try {
      const u = new URL(url);
      return u.protocol === "https:" && this.#desc.isOwnOrigin(u.origin);
    } catch {
      return false;
    }
  }

  /** What the page's first load asks for: the address `openAt` was given, once, else the App's home. */
  firstUrl(): string {
    const url = this.#startUrl ?? this.#desc.url;
    this.#startUrl = undefined;
    return url;
  }

  /** The page is gone (an idle unload): back to a fresh, home-bound state. */
  reset(): void {
    this.#inSearch = false;
    this.#page = this.#desc.route.idle;
    this.#routes = this.#desc.route.tracker();
    this.#atHome = true;
    this.#loadingHome = false;
    this.#startUrl = undefined;
    this.#setPending(false);
    this.#emit({ type: "route", home: true });
  }

  /** The host is going for good: no timer of the core's is left running. */
  dispose(): void {
    this.hidden();
    clearTimeout(this.#skipTimer);
    this.#skipTimer = undefined;
    clearTimeout(this.#searchTimer);
    this.#searchTimer = undefined;
    clearTimeout(this.#routeTimer);
    clearTimeout(this.#homeTimer);
    this.#homeTimer = undefined;
    this.#setPending(false);
  }

  shown(): void {
    this.#timer ??= setInterval(() => this.#poll(), POLL_MS);
  }

  hidden(): void {
    this.#tracks = undefined;
    this.#tracksAt = 0;
    this.#reportPlayback(undefined);
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #poll(): void {
    this.#pollPlayback();
    if (!this.#pollsRoute) return;
    void this.#engine
      .run(this.#desc.route.script)
      .then((page) => {
        this.#page = page;
        this.syncRoute(this.#engine.url());
      })
      .catch(() => {});
  }

  /** Reads the page's playing video; tracks come from the adapter, asked at most every 2 s. */
  #pollPlayback(): void {
    if (this.#probing || !this.#engine.visible()) return;
    const adapter = this.#desc.playback;
    const now = Date.now();
    const askTracks = !!adapter?.tracks && now - this.#tracksAt >= TRACKS_EVERY_MS;
    const adapterSeeks = !!adapter?.seek;
    const probeOptions = {
      tracks: askTracks ? adapter!.tracks!() : undefined,
      active: adapter?.active?.(),
      ad: adapter?.ad?.(),
      speeds: adapter?.speeds,
      artwork: adapter?.artwork?.(),
      title: adapter?.title?.(),
      id: adapter?.titleId?.(),
      prompt: adapter?.prompt?.(),
    };
    const probe = playbackProbe({
      ...probeOptions,
      // A plain HTML5 <video> needs no adapter: seek, speed and textTracks work anyway.
      generic: !adapterSeeks,
    });
    // A child frame is a plain player: no adapter, no outer-page fallback (the main frame answers title/artwork).
    const childProbe = playbackProbe({
      generic: !adapterSeeks,
      fallback: false,
    });
    this.#probing = true;
    void this.#probeAcrossFrames(probe, childProbe)
      .then((answer) => {
        if (!this.#engine.visible()) return;
        const found = (answer ?? undefined) as PlaybackReport | undefined;
        const foundTracks = (answer as { tracks?: TrackReport } | undefined)?.tracks;
        if (askTracks) {
          this.#tracksAt = now;
          this.#tracks = foundTracks;
        }
        const tracks = foundTracks ?? this.#tracks;
        const report = composeReport(
          found,
          tracks,
          adapterSeeks,
          this.#desc.artworkHosts,
          !adapterSeeks,
        );
        // An ad is not the title: no address to resume.
        const resume =
          report && !report.ad && this.#desc.resume?.(this.#engine.url(), report.position);
        this.#reportPlayback(report && resume ? { ...report, resume } : report);
      })
      .catch(() => this.#reportPlayback(undefined))
      .finally(() => {
        this.#probing = false;
      });
  }

  /** Bounds a probe-time `engine.run` call so a stalled main frame can never wedge `#probing`. */
  #runProbe(script: string): Promise<unknown> {
    let raw: Promise<unknown>;
    try {
      raw = this.#engine.run(script);
    } catch {
      return Promise.resolve(undefined);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      raw.catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1_500);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  /**
   * Runs `probe` in the main frame; when it finds no video there, probes each child `<iframe>`
   * (cross-origin included) via `engine.runFrames`, picking the frame's best. `probe` in the child
   * carries no adapter and no outer-page fallback, so a plain `<video>` player iframe is enough.
   */
  async #probeAcrossFrames(probe: string, childProbe: string): Promise<unknown> {
    const main = await this.#runProbe(probe);
    if (main) return main;
    if (!this.#engine.runFrames) return undefined;
    // Probe every child <iframe> (cross-origin included); main already said no. Keep outer-page title/artwork from the main frame.
    const answers = await this.#engine.runFrames(childProbe).catch(() => [] as unknown[]);
    const child = answers.find((a) => a != null);
    if (!child) return undefined;
    return mergeOuter(child as PlaybackReport, await this.#outerPage().catch(() => ({})));
  }

  /** The outer page's `navigator.mediaSession` + `h1`/`og:title`/`<title>`/`og:image`, for a video inside a child frame. */
  async #outerPage(): Promise<{ title?: string; artwork?: string }> {
    const answer = (await this.#runProbe(OUTER_PAGE_SCRIPT)) as
      | { title?: string; artwork?: string }
      | undefined;
    return answer ?? {};
  }

  #reportPlayback(next: PlaybackReport | undefined): void {
    if (sameReport(this.#report, next)) return;
    this.#report = next;
    this.#emit({ type: "playback", playback: next });
  }

  #run(script: string): void {
    void this.#engine.run(script).catch(() => {});
  }

  /** Runs `script` in every frame when the engine can (a video may be in a child <iframe>); else the main frame. */
  #dispatch(script: string): void {
    if (this.#engine.runFrames) void this.#engine.runFrames(script).catch(() => {});
    else this.#run(script);
  }

  seekTo(seconds: number): void {
    const script = this.#desc.playback?.seek?.(seconds);
    if (script) return this.#run(script);
    // No adapter seek: a plain HTML5 <video> seeks `currentTime`, in whichever frame holds it.
    this.#dispatch(html5SeekScript(seconds));
  }

  pressPrompt(id: PromptId): void {
    const script = this.#desc.playback?.pressPrompt?.(id);
    if (script) this.#run(script);
  }

  setSpeed(speed: number): void {
    const script = this.#desc.playback?.setSpeed?.(speed);
    if (script) return this.#run(script);
    // No adapter speed: a plain HTML5 <video> `playbackRate`, in whichever frame holds it.
    this.#dispatch(html5SetSpeedScript(speed));
  }

  setTrack(kind: TrackKind, id: string): void {
    const script = this.#desc.playback?.setTrack?.(kind, id);
    if (script) return this.#run(script);
    // No adapter tracks: a plain HTML5 <video> `textTracks` / `audioTracks`, in whichever frame holds it.
    this.#dispatch(html5SetTrackScript(kind, id));
  }

  playPause(): void {
    const playback = this.#desc.playback;
    if (playback?.playPause) return this.#run(playback.playPause());
    this.#engine.press("MediaPlayPause");
  }

  sendKey(key: YouTubeKey): void {
    const keyCode = this.#desc.keyCodes[key];
    if (key === "back" && this.#desc.backByHistory) {
      // The player's bar and a pop-up close the site's own way (its Escape, or the page hiding the bar); history back is for the player and pages Couch doesn't know.
      void this.#engine
        .run(BACK_QUERY)
        .catch(() => "")
        .then((answer) => {
          const todo = backAction(answer);
          if (todo === "history") return this.#historyBack();
          if (todo === "press") this.#engine.press(keyCode);
          this.#emit({ type: "backHandled" });
        });
      return;
    }
    this.#engine.press(keyCode);
  }

  /** Back as far as the page's own pop-ups and panels: closes one if there is one, and never moves in history. */
  async closeOverlay(): Promise<boolean> {
    const answer = await this.#engine.run(BACK_QUERY).catch(() => "");
    const todo = backAction(answer);
    if (todo === "press") this.#engine.press(this.#desc.keyCodes.back);
    return todo !== "history";
  }

  /**
   * History back, or the App's home when there is no page behind this one: a title that was the page's first load
   * (a Continue open, a deep link) has nothing to go back to, and Back must still reach home. A full load takes
   * longer than a history step, so the Back that starts it is reported as handled (not a stuck Back); a Back
   * during the load does nothing, so if home never arrives the App's stuck-Back rule still offers to leave.
   */
  async #historyBack(): Promise<void> {
    if (!this.#loadingHome && (await this.#engine.canGoBack().catch(() => false)))
      return this.#engine.goBack();
    if (this.#atHome || this.#loadingHome) return;
    this.#loadingHome = true;
    this.#engine.load(this.#desc.url);
    this.#emit({ type: "backHandled" });
  }

  scrollToTop(): void {
    this.#run("window.scrollTo({ top: 0, behavior: 'smooth' })");
  }

  /**
   * Skips by the adapter's seek, else by driving the App's own scrubber with keys (Left/Right, then
   * OK after the last press). j/l, media fast-forward keys and bare arrows do not seek in YouTube's TV player.
   */
  seekBy(seconds: number): void {
    const seekable = !!this.#desc.playback?.seek || this.#report?.canSeek === true;
    const target = seekable ? skipTarget(this.#report, seconds) : undefined;
    if (target !== undefined) return this.seekTo(target);
    // Keys for the player, not for Couch's focus layer (which would move its highlight over the bar).
    if (this.#desc.focus) {
      this.#run(
        `window.__couchRawKeys && window.__couchRawKeys(${(this.#desc.skip?.commitMs ?? 0) + 1500})`,
      );
    }
    const now = Date.now();
    const skip = this.#desc.skip;
    const plan = seekPlan(
      this.#desc,
      seconds,
      now - this.#lastSkipAt < (skip?.controlsHideMs ?? 0),
    );
    for (const key of plan.keys) this.sendKey(key);
    if (!skip || !plan.commit) return;
    this.#lastSkipAt = now;
    clearTimeout(this.#skipTimer);
    this.#skipTimer = setTimeout(() => {
      this.sendKey("ok");
      this.#lastSkipAt = 0;
    }, skip.commitMs);
  }

  submitSearch(text: string): void {
    const search = this.#desc.search;
    if (!search) return;
    // A field in the page that has focus (a sign-in form) is what the household is typing into.
    const typed =
      search.typeIntoField === false
        ? Promise.resolve(false)
        : this.#engine.run(typeIntoFieldScript(text)).catch(() => false);
    void typed.then((done) => {
      if (done === true) return this.#engine.focus();
      // Going to search is Couch's own doing, not the household opening the App's search screen.
      this.#inSearch = true;
      const url = search.urlFor(text);
      if (search.typeIntoField === false) void this.#engine.run(BLUR_ACTIVE_SCRIPT).catch(() => {});
      if (this.#engine.url() !== url) {
        if (search.navigate === "history" && this.#onOwnOrigin()) this.#routeInPage(url);
        else this.#engine.load(url);
      } else if (search.navigate === "history") this.#run(RESET_FOCUS_SCRIPT);
      this.#engine.focus();
    });
  }

  #onOwnOrigin(): boolean {
    try {
      return this.#desc.isOwnOrigin(new URL(this.#engine.url()).origin);
    } catch {
      return false;
    }
  }

  /** Pushes `url` and fires popstate so the App's router follows in the same document; loads it if the page doesn't route. */
  #routeInPage(url: string): void {
    const want = new URL(url);
    const search = this.#desc.search;
    const routed = !!search?.routed;
    const done = async (): Promise<boolean> => {
      if (search?.routed)
        return (await this.#engine.run(search.routed(url)).catch(() => false)) === true;
      try {
        const now = new URL(this.#engine.url());
        return now.pathname + now.search === want.pathname + want.search;
      } catch {
        return false;
      }
    };
    const fallback = () => {
      void done().then((ok) => {
        if (!ok) this.#engine.load(url);
      });
    };
    clearTimeout(this.#routeTimer);
    void this.#engine
      .run(
        `(function(u){try{history.pushState(null,"",u);dispatchEvent(new PopStateEvent("popstate",{state:null}));${RESET_FOCUS_SCRIPT};return true}catch(e){return false}})(${JSON.stringify(want.pathname + want.search)})`,
      )
      .catch(() => false)
      .then((ok) => {
        if (ok === false) return fallback();
        if (!routed) {
          this.#routeTimer = setTimeout(fallback, SAME_DOCUMENT_ROUTE_MS);
          return;
        }
        // The page's router draws the search a moment after the address changes: asked until it says so, then loaded.
        const until = Date.now() + SAME_DOCUMENT_ROUTE_MS;
        const ask = () => {
          void done().then((ok) => {
            if (ok) return;
            if (Date.now() >= until) return this.#engine.load(url);
            this.#routeTimer = setTimeout(ask, ROUTE_ASK_MS);
          });
        };
        this.#routeTimer = setTimeout(ask, ROUTE_ASK_MS);
      });
  }

  showSearchBar(text: string | undefined): void {
    const search = this.#desc.search;
    if (search) this.#run(searchBarScript(text, search.placeholder));
  }
}
