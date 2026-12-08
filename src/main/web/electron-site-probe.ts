import { BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import type { SiteProbe, SiteProbeResult } from "../ports/site-probe.ts";
import type { FocusLayout } from "./page-focus.ts";

/** ~8–10 s single-load timeout for the hidden probe view. */
export const PROBE_TIMEOUT_MS = 9000;

/**
 * Main-world script run once in the hidden view; returns a serializable snapshot (never throws into
 * the page). Deterministic: no LLM, no network beyond the site's own manifest.
 */
export const PROBE_SCRIPT = `(async function () {
  try {
    var out = {};
    out.title = (document.title || "").trim() || undefined;

    // web app manifest name + icon
    try {
      var link = document.querySelector('link[rel~="manifest"]');
      if (link && link.href) {
        var resp = await fetch(link.href);
        var manifest = await resp.json();
        if (manifest) {
          out.name = (manifest.name || manifest.short_name || "").trim() || undefined;
          if (Array.isArray(manifest.icons) && manifest.icons.length) {
            var icons = manifest.icons.slice().sort(function (a, b) { return iconSize(b) - iconSize(a); });
            var mi = new URL(icons[0].src, link.href).toString();
            out.manifestIcon = mi;
          }
        }
      }
    } catch (e) {}

    function iconSize(icon) {
      try {
        var s = String(icon.sizes || "0x0").split("x");
        return (parseInt(s[0], 10) || 0) * (parseInt(s[1], 10) || 0);
      } catch (e) { return 0; }
    }

    // icon candidates in priority order: apple-touch-icon > manifest icon > <link rel=icon> > /favicon.ico
    var candidates = [];
    function addIcon(href) {
      if (!href) return;
      try {
        var abs = new URL(href, location.href).toString();
        if (candidates.indexOf(abs) === -1) candidates.push(abs);
      } catch (e) {}
    }
    function addLinks(selector, max) {
      var links = Array.prototype.slice.call(document.querySelectorAll(selector));
      links.sort(function (a, b) { return iconSize({ sizes: b.getAttribute("sizes") }) - iconSize({ sizes: a.getAttribute("sizes") }); });
      var added = 0;
      for (var k = 0; k < links.length && added < max; k++) {
        var before = candidates.length;
        addIcon(links[k].href || links[k].getAttribute("href"));
        if (candidates.length > before) added++;
      }
    }
    addLinks('link[rel~="apple-touch-icon"]', 2);
    addIcon(out.manifestIcon);
    addLinks('link[rel~="icon"], link[rel="shortcut icon"]', 2);
    addIcon("/favicon.ico");
    if (candidates.length) {
      out.icons = candidates.slice(0, 6);
      out.icon = candidates[0];
    }

    // search input / URL detection -> searchUrlFor template
    try {
      var forms = Array.prototype.slice.call(document.querySelectorAll("form"));
      var SEARCH_NAMES = ["q", "query", "s", "search", "keyword", "keywords", "term", "searchterm", "search_query", "text"];
      for (var i = 0; i < forms.length; i++) {
        var form = forms[i];
        var method = (form.getAttribute("method") || "get").toLowerCase();
        if (method !== "get") continue;
        var inputs = Array.prototype.slice.call(form.querySelectorAll("input, textarea"));
        var field = null;
        for (var j = 0; j < inputs.length; j++) {
          var inp = inputs[j];
          var type = (inp.getAttribute("type") || "text").toLowerCase();
          if (type === "search") { field = inp; break; }
          var name = (inp.getAttribute("name") || "").toLowerCase();
          if (!field && inp.getAttribute("name") && (SEARCH_NAMES.indexOf(name) !== -1 || name.indexOf("search") !== -1 || name.indexOf("query") !== -1)) field = inp;
        }
        if (!field || !field.getAttribute("name")) continue;
        var action = new URL(form.getAttribute("action") || location.href, location.href);
        var base = action.origin + action.pathname;
        var existing = action.search.replace(/^\\?/, "");
        var extra = existing ? existing + "&" : "";
        out.searchUrlFor = base + "?" + extra + encodeURIComponent(field.getAttribute("name")) + "=%s";
        break;
      }
    } catch (e) {}

    // horizontal rail hints (page-focus rows) + modal scope hints
    try {
      var layout = {};
      var scopes = Array.prototype.slice.call(document.querySelectorAll('[role="dialog"], [aria-modal="true"], .modal, [class*="modal"], [class*="dialog"]'))
        .map(cssPath).filter(Boolean);
      if (scopes.length) layout.scopes = scopes.slice(0, 8);
      var rails = Array.prototype.slice.call(document.querySelectorAll("*")).filter(isRail);
      if (rails.length) layout.rows = { row: cssPath(rails[0]) };
      var selectors = [];
      var focusables = Array.prototype.slice.call(document.querySelectorAll('[data-navigation-href], a[onclick], [role="button"][tabindex="0"]'));
      // extra focusables are already covered by Couch's generic ring; nothing to add
      if (Object.keys(layout).length) out.layout = layout;
      if (selectors.length) out.selectors = selectors;
    } catch (e) {}

    // text size hint from viewport meta; default applied by Couch
    try {
      var viewport = document.querySelector('meta[name="viewport"]');
      var content = viewport ? (viewport.getAttribute("content") || "") : "";
      var m = /width\\s*=\\s*(\\d+)/i.exec(content);
      if (m) out.textSize = parseInt(m[1], 10);
    } catch (e) {}

    out.hideScrollbars = true;
    out.backByHistory = true;

    // light markup sample for gate detection
    try { out.bodyText = (document.body ? document.body.innerText || document.body.textContent || "" : "").slice(0, 4000); } catch (e) {}
    try { out.htmlSnippet = (document.documentElement.outerHTML || "").slice(0, 4000); } catch (e) {}
    out.finalUrl = location.href;

    return out;
  } catch (e) {
    return { error: String(e) };
  }

  function attr(sel) { try { var el = document.querySelector(sel); return el && el.href ? el.href : (el ? el.getAttribute("href") : null); } catch (e) { return null; } }
  function isRail(el) {
    try {
      if (!el || !el.children || el.children.length < 2) return false;
      var cs = window.getComputedStyle(el);
      var overflowX = cs.overflowX || "";
      var scrolls = overflowX === "auto" || overflowX === "scroll" || (el.scrollWidth > el.clientWidth + 4);
      if (!scrolls) return false;
      var disp = cs.display || "";
      return disp === "flex" || disp === "grid" || disp === "-webkit-box" || el.scrollWidth > el.clientWidth + 4;
    } catch (e) { return false; }
  }
  function cssPath(el) {
    try {
      if (el.id) return "#" + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id);
      var parts = [];
      var node = el;
      while (node && node.nodeType === 1 && parts.length < 4) {
        var part = node.tagName.toLowerCase();
        if (node.classList && node.classList.length) {
          part += "." + Array.prototype.slice.call(node.classList, 0, 2).join(".");
        }
        var parent = node.parentElement;
        if (parent) {
          var same = Array.prototype.slice.call(parent.children).filter(function (c) { return c.tagName === node.tagName; });
          if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
        }
        parts.unshift(part);
        node = parent;
      }
      return parts.join(" > ");
    } catch (e) { return ""; }
  }
})()`;

/** Interactive anti-bot or sign-in wall markers (Cloudflare, verification, sign-in). Still saveable. */
const GATED_URL = [
  /\/cdn-cgi\/challenge-platform/i,
  /\/cdn-cgi\//i,
  /\/(verify\d*|challenge|captcha|hcaptcha|recaptcha)(\b|\/|$)/i,
  /\/(login|signin|sign-in|auth)(\b|\/|$)/i,
];
const GATED_TEXT = [
  /just a moment/i,
  /checking your browser/i,
  /attention required/i,
  /verify you are (a )?human/i,
  /verifying you are human/i,
  /cf-browser-verification/i,
  /challenge-platform/i,
  /\bcloudflare\b/i,
  /enable javascript and cookies/i,
  /access denied/i,
  /are you a robot/i,
  /\bcaptcha\b/i,
];

/** Deterministic gate detection from settled URL + page title + a markup/text sample. */
export function detectGated(input: {
  url?: string;
  title?: string;
  bodyText?: string;
  htmlSnippet?: string;
}): boolean {
  const url = input.url ?? "";
  const haystack = `${input.title ?? ""}\n${input.bodyText ?? ""}\n${input.htmlSnippet ?? ""}`;
  if (GATED_URL.some((re) => re.test(url))) return true;
  return GATED_TEXT.some((re) => re.test(haystack));
}

/** Sanitizes the raw injected-script result + settled URL into a `SiteProbeResult`. Never throws. */
export function readSiteProbeResult(raw: unknown, settledUrl?: string): SiteProbeResult {
  const result: SiteProbeResult = {};
  const base = settledUrl ?? "";
  if (!raw || typeof raw !== "object") {
    if (base) result.homeUrl = base;
    result.gated = detectGated({ url: base });
    return result;
  }
  const r = raw as Record<string, unknown>;

  const title = str(r.title);
  if (title) result.title = title;
  const name = str(r.name);
  if (name) result.name = name;

  const icon = str(r.icon) ?? str(r.manifestIcon);
  if (icon) result.icon = absolutize(icon, base);

  const searchUrlFor = str(r.searchUrlFor);
  if (searchUrlFor) result.searchUrlFor = searchUrlFor;

  if (isPositiveInt(r.textSize)) result.textSize = r.textSize;
  if (typeof r.hideScrollbars === "boolean") result.hideScrollbars = r.hideScrollbars;
  if (typeof r.backByHistory === "boolean") result.backByHistory = r.backByHistory;

  const focus = readFocus(r);
  if (focus) result.focus = focus;

  const homeUrl = str(r.finalUrl) ?? base;
  if (homeUrl) result.homeUrl = homeUrl;

  const url = str(r.finalUrl) ?? base;
  result.gated = detectGated({
    url,
    title,
    bodyText: str(r.bodyText),
    htmlSnippet: str(r.htmlSnippet),
  });
  return result;
}

function readFocus(r: Record<string, unknown>): SiteProbeResult["focus"] | undefined {
  const out: { selectors?: string[]; layout?: Partial<FocusLayout> } = {};
  if (Array.isArray(r.selectors)) {
    const sel = r.selectors.filter((s): s is string => typeof s === "string" && !!s);
    if (sel.length) out.selectors = sel;
  }
  if (r.layout && typeof r.layout === "object")
    out.layout = { ...(r.layout as Partial<FocusLayout>) };
  return out.selectors || out.layout ? out : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function absolutize(url: string, base: string): string {
  try {
    return new URL(url, base || undefined).toString();
  } catch {
    return url;
  }
}

const MAX_ICON_BYTES = 256 * 1024;
const ICON_FETCH_TIMEOUT_MS = 3000;

/** Sniff an image MIME type strictly from magic bytes (never trusts Content-Type alone). */
function sniffImageMime(bytes: Uint8Array): string | undefined {
  if (bytes.length < 4) return undefined;
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return "image/png";
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // GIF: 47 49 46 38
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38)
    return "image/gif";
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "image/webp";
  // AVIF: ....ftypavif / ....ftypavis
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73)
  )
    return "image/avif";
  // ICO: 00 00 01 00
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00)
    return "image/x-icon";
  // SVG text
  const head = Buffer.from(bytes.subarray(0, 256)).toString("utf8").trimStart();
  if (/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml";
  return undefined;
}

/** Decode a `data:image/...` URI into raw bytes for size and magic-byte validation. */
function decodeDataImageUri(uri: string): Uint8Array | undefined {
  const m = /^data:image\/[a-z0-9.+-]+(;[^,]*)?,(.*)$/is.exec(uri);
  if (!m) return undefined;
  const params = m[1] ?? "";
  const body = m[2] ?? "";
  if (body.length > MAX_ICON_BYTES * 2) return undefined;
  try {
    if (/;base64$/i.test(params)) return new Uint8Array(Buffer.from(body, "base64"));
    return new Uint8Array(Buffer.from(decodeURIComponent(body), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Validates fetched icon bytes (size ≤ 256 KB + magic-byte signature) and encodes them as a
 * `data:image/...;base64,...` URI so the renderer's CSP (`img-src 'self' file: data:`) can display
 * the site's favicon/logo offline and without external network requests.
 */
export function iconToDataUri(bytes: Uint8Array): string | undefined {
  if (!bytes.length || bytes.length > MAX_ICON_BYTES) return undefined;
  const mime = sniffImageMime(bytes);
  if (!mime) return undefined;
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** Reads at most `maxBytes` from a Response without buffering oversized bodies in memory. */
async function readBoundedBytes(resp: Response, maxBytes: number): Promise<Uint8Array | undefined> {
  const lengthHeader = resp.headers.get("content-length");
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await resp.body?.cancel();
      } catch {
        /* best effort */
      }
      return undefined;
    }
  }
  if (!resp.body) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    return buf.length <= maxBytes ? buf : undefined;
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Tries candidate icon URLs in order within `deadlineMs` (epoch ms, default `Date.now() + 3000`)
 * and returns the first valid `data:image/...` URI. Never throws.
 */
export async function fetchIconDataUri(
  urls: string[],
  fetcher: (url: string, init?: RequestInit) => Promise<Response>,
  deadlineMs: number = Date.now() + ICON_FETCH_TIMEOUT_MS,
): Promise<string | undefined> {
  for (const url of urls) {
    if (!url) continue;
    if (/^data:image\//i.test(url)) {
      const decoded = decodeDataImageUri(url);
      const validated = decoded ? iconToDataUri(decoded) : undefined;
      if (validated) return validated;
      continue;
    }
    if (!/^https?:\/\//i.test(url)) continue;
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) break;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(ICON_FETCH_TIMEOUT_MS, remaining));
    try {
      const resp = await fetcher(url, { signal: ctrl.signal, redirect: "follow" });
      if (!resp.ok) continue;
      const buf = await readBoundedBytes(resp, MAX_ICON_BYTES);
      const uri = buf ? iconToDataUri(buf) : undefined;
      if (uri) return uri;
    } catch {
      /* try next candidate */
    } finally {
      clearTimeout(timer);
    }
  }
  return undefined;
}

function collectIconCandidates(raw: unknown, fallbackIcon?: string): string[] {
  const list: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim() && !list.includes(value.trim()))
      list.push(value.trim());
  };
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (Array.isArray(r.icons)) for (const u of r.icons) add(u);
    add(r.icon);
    add(r.manifestIcon);
  }
  add(fallbackIcon);
  return list;
}

/**
 * Real probe (Ticket #89): a hidden, throwaway Chromium view, one load, ~8–10 s total timeout, no
 * LLM / API key, no persisted session. Never rejects; a failure is `{ failed: true }`.
 */
export class ElectronSiteProbe implements SiteProbe {
  async probe(url: string): Promise<SiteProbeResult> {
    const deadline = Date.now() + PROBE_TIMEOUT_MS;
    let win: BrowserWindow | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 800,
        webPreferences: {
          partition: `probe-${randomUUID()}`, // throwaway, non-persistent
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      const wc = win.webContents;
      // the probe only reads; never open windows or save downloads
      try {
        wc.setWindowOpenHandler(() => ({ action: "deny" }));
        wc.session.on("will-download", (event) => event.preventDefault());
      } catch {
        /* older shells */
      }

      const loaded = new Promise<void>((resolve) => {
        const done = () => resolve();
        wc.once("did-finish-load", done);
        wc.once("did-fail-load", done);
        wc.once("render-process-gone", done);
      });
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
      });

      await Promise.race([
        (async () => {
          try {
            await win!.loadURL(url);
          } catch {
            /* did-fail-load also resolves; a timeout still applies */
          }
          await loaded;
        })(),
        timeout,
      ]);

      const scriptRemaining = deadline - Date.now();
      let scriptTimer: ReturnType<typeof setTimeout> | undefined;
      const raw =
        scriptRemaining > 0
          ? await Promise.race([
              wc.executeJavaScript(PROBE_SCRIPT).catch(() => undefined),
              new Promise<undefined>((resolve) => {
                scriptTimer = setTimeout(() => resolve(undefined), scriptRemaining);
              }),
            ]).finally(() => {
              if (scriptTimer) clearTimeout(scriptTimer);
            })
          : undefined;
      if (raw === undefined) return { failed: true };
      const settledUrl = wc.getURL();
      const result = readSiteProbeResult(raw, settledUrl);
      const candidates = collectIconCandidates(raw, result.icon).map((c) =>
        absolutize(c, settledUrl),
      );
      if (candidates.length) {
        const inlined = await fetchIconDataUri(
          candidates,
          (u, init) => wc.session.fetch(u, init),
          deadline,
        );
        if (inlined) result.icon = inlined;
        else delete result.icon;
      }
      return result;
    } catch {
      return { failed: true };
    } finally {
      if (timer) clearTimeout(timer);
      try {
        win?.destroy();
      } catch {
        /* already gone */
      }
    }
  }
}
