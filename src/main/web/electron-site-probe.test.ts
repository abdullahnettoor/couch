import { Script } from "node:vm";
import { describe, expect, test, vi } from "vite-plus/test";

vi.mock("electron", () => ({ BrowserWindow: class {} }));

const {
  PROBE_SCRIPT,
  PROBE_TIMEOUT_MS,
  detectGated,
  readSiteProbeResult,
  iconToDataUri,
  fetchIconDataUri,
} = await import("./electron-site-probe.ts");

describe("PROBE_SCRIPT", () => {
  test("is valid JavaScript, single-load, deterministic (no LLM/API key, no network beyond the site's own manifest)", () => {
    expect(() => new Script(PROBE_SCRIPT)).not.toThrow();
    expect(PROBE_SCRIPT).not.toMatch(/fetch\((?!link\.href)/); // only fetches the page's own manifest
    expect(PROBE_SCRIPT).not.toMatch(/api[_-]?key|openai|anthropic/i);
  });

  test("8–10 s timeout", () => {
    expect(PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(8000);
    expect(PROBE_TIMEOUT_MS).toBeLessThanOrEqual(10000);
  });
});

describe("detectGated", () => {
  test("Cloudflare interactive anti-bot challenge", () => {
    expect(detectGated({ title: "Just a moment...", url: "https://x.example/" })).toBe(true);
    expect(
      detectGated({
        bodyText: "Checking your browser before accessing",
        url: "https://x.example/",
      }),
    ).toBe(true);
    expect(
      detectGated({
        htmlSnippet: '<div id="cf-browser-verification"></div>',
        url: "https://x.example/",
      }),
    ).toBe(true);
    expect(detectGated({ url: "https://x.example/cdn-cgi/challenge-platform/h/b" })).toBe(true);
  });

  test("redirecting verify / sign-in gate (netmirror.gg -> net11.cc/verify2)", () => {
    expect(detectGated({ url: "https://net11.cc/verify2" })).toBe(true);
    expect(detectGated({ url: "https://x.example/verify" })).toBe(true);
    expect(detectGated({ url: "https://x.example/login" })).toBe(true);
  });

  test("an ordinary page is not gated", () => {
    expect(detectGated({ url: "https://x.example/", title: "X", bodyText: "Welcome to X" })).toBe(
      false,
    );
  });
});

describe("readSiteProbeResult", () => {
  test("extracts title/manifest name & icon, searchUrlFor, layout hints, textSize, settled home origin", () => {
    const r = readSiteProbeResult(
      {
        title: "NetMirror",
        name: "NetMirror TV",
        icon: "/icon.png",
        searchUrlFor: "https://net11.cc/search?q=%s",
        textSize: 1440,
        hideScrollbars: true,
        backByHistory: true,
        layout: { rows: { row: ".rail" }, scopes: [".modal"] },
        finalUrl: "https://net11.cc/",
      },
      "https://net11.cc/",
    );
    expect(r.title).toBe("NetMirror");
    expect(r.name).toBe("NetMirror TV");
    expect(r.icon).toBe("https://net11.cc/icon.png"); // resolved against settled URL
    expect(r.searchUrlFor).toBe("https://net11.cc/search?q=%s");
    expect(r.textSize).toBe(1440);
    expect(r.hideScrollbars).toBe(true);
    expect(r.backByHistory).toBe(true);
    expect(r.focus?.layout?.rows?.row).toBe(".rail");
    expect(r.focus?.layout?.scopes).toEqual([".modal"]);
    expect(r.homeUrl).toBe("https://net11.cc/");
    expect(r.gated).toBe(false);
  });

  test("defaults textSize handling left to Couch; junk dropped; never throws", () => {
    expect(readSiteProbeResult(null, "https://x.example/").homeUrl).toBe("https://x.example/");
    expect(readSiteProbeResult("nonsense", "https://x.example/").gated).toBe(false);
    const r = readSiteProbeResult(
      { title: 5, textSize: -3, hideScrollbars: "yes", layout: 9 },
      "https://x.example/",
    );
    expect(r.title).toBeUndefined();
    expect(r.textSize).toBeUndefined();
    expect(r.hideScrollbars).toBeUndefined();
    expect(r.focus).toBeUndefined();
  });

  test("simulated redirect / Cloudflare-gate responses", () => {
    const gated = readSiteProbeResult(
      {
        title: "Just a moment...",
        finalUrl: "https://net11.cc/verify2",
        htmlSnippet: "cf-browser-verification",
      },
      "https://net11.cc/verify2",
    );
    expect(gated.homeUrl).toBe("https://net11.cc/verify2");
    expect(gated.gated).toBe(true);
  });
});

describe("iconToDataUri & fetchIconDataUri", () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const icoBytes = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const htmlBytes = new TextEncoder().encode("<!doctype html><html><body>404</body></html>");

  test("sniffs PNG, ICO, and SVG magic bytes into data:image/... URIs and rejects non-image/empty/oversized bytes", () => {
    expect(iconToDataUri(pngBytes)).toMatch(/^data:image\/png;base64,/);
    expect(iconToDataUri(icoBytes)).toMatch(/^data:image\/x-icon;base64,/);
    expect(iconToDataUri(svgBytes)).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(iconToDataUri(htmlBytes)).toBeUndefined();
    expect(iconToDataUri(new Uint8Array())).toBeUndefined();
    expect(iconToDataUri(new Uint8Array(300 * 1024))).toBeUndefined();
  });

  test("fetchIconDataUri validates data: URIs (magic bytes + 256 KB cap) and rejects spoofed MIME headers", async () => {
    const fakeDataUri = `data:image/png;base64,${Buffer.from(htmlBytes).toString("base64")}`;
    const validDataUri = `data:image/png;base64,${Buffer.from(pngBytes).toString("base64")}`;
    const multilineSvg =
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg">\n<rect width="10" height="10"/>\n</svg>';
    const spoofedFetcher = async (): Promise<Response> =>
      new Response(htmlBytes, { status: 200, headers: { "content-type": "image/png" } });
    expect(
      await fetchIconDataUri([fakeDataUri, "https://x.example/spoof.png"], spoofedFetcher),
    ).toBeUndefined();
    expect(await fetchIconDataUri([fakeDataUri, validDataUri], spoofedFetcher)).toBe(validDataUri);
    expect(await fetchIconDataUri([multilineSvg], spoofedFetcher)).toMatch(
      /^data:image\/svg\+xml;base64,/,
    );
  });

  test("fetchIconDataUri respects the overall deadline and stops when expired", async () => {
    const seen: string[] = [];
    const fetcher = async (url: string): Promise<Response> => {
      seen.push(url);
      return new Response(pngBytes, { status: 200 });
    };
    const uri = await fetchIconDataUri(
      ["https://x.example/a.png", "https://x.example/b.png"],
      fetcher,
      Date.now() - 10,
    );
    expect(uri).toBeUndefined();
    expect(seen).toEqual([]);
  });

  test("fetchIconDataUri rejects oversized Content-Length and aborts oversized streams without buffering", async () => {
    let pulled = 0;
    const hugeStream = () =>
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled++;
            controller.enqueue(new Uint8Array(64 * 1024));
          },
        },
        { highWaterMark: 0 },
      );
    const fetcher = async (url: string): Promise<Response> => {
      if (url.endsWith("declared.png")) {
        return new Response(hugeStream(), {
          status: 200,
          headers: { "content-length": String(512 * 1024) },
        });
      }
      return new Response(hugeStream(), { status: 200 });
    };
    expect(await fetchIconDataUri(["https://x.example/declared.png"], fetcher)).toBeUndefined();
    expect(pulled).toBe(0);
    expect(await fetchIconDataUri(["https://x.example/streamed.png"], fetcher)).toBeUndefined();
    expect(pulled).toBeLessThanOrEqual(6);
  });

  test("fetchIconDataUri falls through 404/HTML candidates to the next valid image", async () => {
    const seen: string[] = [];
    const fetcher = async (url: string): Promise<Response> => {
      seen.push(url);
      if (url.endsWith("missing.png")) return new Response("nope", { status: 404 });
      if (url.endsWith("page.html"))
        return new Response(htmlBytes, { status: 200, headers: { "content-type": "text/html" } });
      return new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } });
    };
    const uri = await fetchIconDataUri(
      ["https://x.example/missing.png", "https://x.example/page.html", "https://x.example/ok.png"],
      fetcher,
    );
    expect(seen).toEqual([
      "https://x.example/missing.png",
      "https://x.example/page.html",
      "https://x.example/ok.png",
    ]);
    expect(uri).toMatch(/^data:image\/png;base64,/);
  });
});
