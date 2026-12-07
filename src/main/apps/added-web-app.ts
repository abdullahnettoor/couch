import type { Confirmation, PromptId, TrackKind } from "../../shared/protocol.ts";
import type { TextSize } from "../../shared/text-size.ts";
import type { YouTube, YouTubeEvent } from "../ports/youtube.ts";
import { ADDED_APP_KIND } from "./added-apps.ts";
import type { App, AppEvent, AppKey, AppKind, AppTyping } from "./app.ts";
import type { AddedWebAppRecord } from "./added-apps.ts";

/** A Back sent to the page that changed no route within this long counts as already at home. */
const BACK_SETTLE_MS = 800;

/**
 * An Added Web App as a first-class `App`: a household-added streaming site on its own Chromium
 * (the host it wraps), Back going back in the page's history, and a renameable label.
 */
export class AddedWebApp implements App {
  readonly kind: AppKind = ADDED_APP_KIND;
  readonly id: string;
  label: string;
  readonly showVolume = true;
  readonly showSkip = false;
  /** Typing passthrough; offered when the probed site has a search (`searchUrlFor`, Ticket #89). */
  typing: AppTyping | undefined;
  #port: YouTube;
  #clock: { now(): number };
  #home = true;
  #route: string | undefined;
  /** The page's address as last reported by route events. */
  #url: string | undefined;
  #backAt: number | undefined;
  #listeners = new Set<(event: AppEvent) => void>();

  constructor(
    port: YouTube,
    id: string,
    label: string,
    clock: { now(): number },
    options: { typing?: AppTyping; searchUrlFor?: string } = {},
  ) {
    this.#port = port;
    this.#clock = clock;
    this.id = id;
    this.label = label;
    this.typing =
      options.typing ??
      (options.searchUrlFor
        ? {
            label: `Search ${label}`,
            submitSearch: (text: string) => port.submitSearch(text),
            showSearchBar: (text: string | undefined) => port.showSearchBar(text),
            captureText: (on: boolean) => port.captureText(on),
          }
        : undefined);
    port.onEvent((event: YouTubeEvent) => {
      if (event.type === "backHandled") {
        this.#backAt = undefined;
        return;
      }
      if (event.type !== "route") return this.#emit(event);
      const key = `${event.home}|${event.url ?? ""}`;
      if (key === this.#route) return;
      this.#route = key;
      this.#home = event.home;
      if (event.url) this.#url = event.url;
      this.#backAt = undefined;
    });
  }

  #emit(event: AppEvent): void {
    for (const l of this.#listeners) l(event);
  }

  back(): "leave" | "handled" {
    const now = this.#clock.now();
    const stuck = this.#backAt !== undefined && now - this.#backAt >= BACK_SETTLE_MS;
    if (stuck || this.#home) {
      this.#backAt = undefined;
      return "leave";
    }
    this.#backAt = now;
    this.#port.sendKey("back");
    return "handled";
  }

  show(note?: string): void {
    this.#port.show(note);
  }
  hide(): void {
    this.#port.hide();
  }
  sendKey(key: AppKey): void {
    this.#port.sendKey(key);
  }
  playPause(): void {
    this.#port.playPause();
  }
  seekBy(seconds: number): void {
    this.#port.seekBy(seconds);
  }
  seekTo(seconds: number): void {
    this.#port.seekTo?.(seconds);
  }
  setTrack(kind: TrackKind, id: string): void {
    this.#port.setTrack?.(kind, id);
  }
  pressPrompt(id: PromptId): void {
    this.#port.pressPrompt?.(id);
  }
  setSpeed(speed: number): void {
    this.#port.setSpeed?.(speed);
  }
  openAt(url: string): void {
    this.#port.openAt(url);
  }
  /** The page currently open in the App, as last reported; used by in-place Re-scan. */
  currentUrl(): string | undefined {
    return this.#url;
  }
  get supportsTextSize(): boolean {
    return this.#port.supportsTextSize === true;
  }
  setTextSize(size: TextSize): void {
    this.#port.setTextSize?.(size);
  }
  drawVolume(percent: number | undefined): void {
    this.#port.showVolume(percent);
  }
  showConfirm(confirm: Confirmation | undefined): void {
    this.#port.showConfirm(confirm);
  }
  setVolume(percent: number): void {
    this.#port.setVolume(percent);
  }
  setOutputDevice(name: string | undefined): Promise<boolean> {
    return this.#port.setOutputDevice(name);
  }
  restart(): void {
    this.#port.restart();
  }
  onEvent(listener: (event: AppEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** Re-scan in place (no reload): refreshed name + probed search. */
  applyRecord(record: AddedWebAppRecord): void {
    this.label = record.label;
    const searchUrlFor = record.site?.searchUrlFor;
    this.typing = searchUrlFor
      ? {
          label: `Search ${record.label}`,
          submitSearch: (text: string) => this.#port.submitSearch(text),
          showSearchBar: (text: string | undefined) => this.#port.showSearchBar(text),
          captureText: (on: boolean) => this.#port.captureText(on),
        }
      : undefined;
  }

  /** The web host, so the caller can tear it down (`ElectronWebApp.dispose`). */
  get host(): YouTube {
    return this.#port;
  }
}
