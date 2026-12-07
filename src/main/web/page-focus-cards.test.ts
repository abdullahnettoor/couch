import { describe, expect, test } from "vite-plus/test";
import { pageFocusFunction, updatePageFocusScript, type FocusLayout } from "./page-focus.ts";
import { runFocusScript } from "./page-focus-runner.ts";
import { snapshotPage, type SnapNode, type Snapshot } from "./snapshot-page.ts";

const VIEW = { width: 1000, height: 800 };

/** A modern streaming card page at the page-focus snapshot seam. */
function cardRig(tree: SnapNode, layout: FocusLayout = {}) {
  const snap: Snapshot = { url: "https://stream.example/", view: VIEW, tree };
  const page = snapshotPage(snap);
  const run = runFocusScript(pageFocusFunction([], layout), {
    document: page.doc,
    href: snap.url,
    width: VIEW.width,
    height: VIEW.height,
    scroll: page.scroll,
    getComputedStyle: () => ({ visibility: "visible", display: "block", zIndex: "auto" }),
  });
  /** OK: which element was clicked, if any. */
  const ok = (): SnapNode | undefined => {
    const before = new Map(page.all.map((e) => [e, e.clicks]));
    run.key("Enter");
    const hit = page.all.find((e) => e.clicks > before.get(e)!);
    return hit ? ({ t: hit.tagName, a: hit.attrs, r: [0, 0, 0, 0] } as SnapNode) : undefined;
  };
  /** The element the ring is on: OK clicks it; the click is undone. */
  const on = () => {
    const before = new Map(page.all.map((e) => [e, e.clicks]));
    run.key("Enter");
    const hit = page.all.find((e) => e.clicks > before.get(e)!);
    if (hit) hit.clicks = before.get(hit)!;
    return hit;
  };
  return { ...run, page, ok, on };
}

const page = (children: SnapNode[]): SnapNode => ({ t: "div", r: [0, 0, 1000, 800], c: children });

describe("modern streaming cards at the page-focus snapshot seam", () => {
  test('a [role="button"][tabindex="0"] card is focusable and OK clicks it', () => {
    const p = cardRig(
      page([
        {
          t: "div",
          a: { role: "button", tabindex: "0", "data-name": "card" },
          r: [300, 300, 200, 100],
          c: [{ t: "span", r: [300, 300, 200, 100], x: "Title" }],
        },
      ]),
    );
    expect(p.ring.style.display).toBe("block");
    const card = p.page.all.find((e) => e.attrs.role === "button")!;
    p.key("Enter");
    expect(card.clicks).toBe(1);
  });

  test("a [data-navigation-href] card is focusable and OK clicks it", () => {
    const p = cardRig(
      page([
        {
          t: "div",
          a: { "data-navigation-href": "/watch/42", "data-name": "card" },
          r: [300, 300, 200, 100],
          c: [{ t: "span", r: [300, 300, 200, 100], x: "Title" }],
        },
      ]),
    );
    expect(p.ring.style.display).toBe("block");
    const card = p.page.all.find((e) => e.attrs["data-navigation-href"] === "/watch/42")!;
    p.key("Enter");
    expect(card.clicks).toBe(1);
  });

  test("an <a onclick> link is focusable and OK clicks it", () => {
    const p = cardRig(
      page([
        {
          t: "a",
          a: { onclick: "go()", "data-name": "link" },
          r: [300, 300, 200, 100],
          x: "Watch",
        },
      ]),
    );
    expect(p.ring.style.display).toBe("block");
    const link = p.page.all.find((e) => e.attrs["data-name"] === "link")!;
    p.key("Enter");
    expect(link.clicks).toBe(1);
  });

  test('inner tabindex="-1" duplicate links inside a focusable card are ignored', () => {
    const p = cardRig(
      page([
        {
          t: "div",
          a: { role: "button", tabindex: "0", "data-name": "card" },
          r: [300, 300, 200, 100],
          c: [
            { t: "span", r: [300, 300, 200, 100], x: "Title" },
            {
              t: "a",
              a: { href: "/watch/42", tabindex: "-1", "data-name": "inner-href" },
              r: [300, 300, 200, 100],
              x: "Title",
            },
            {
              t: "a",
              a: { onclick: "go()", tabindex: "-1", "data-name": "inner-onclick" },
              r: [300, 300, 200, 100],
              x: "Play",
            },
          ],
        },
      ]),
    );
    const card = p.page.all.find((e) => e.attrs["data-name"] === "card")!;
    const innerHref = p.page.all.find((e) => e.attrs["data-name"] === "inner-href")!;
    const innerOnclick = p.page.all.find((e) => e.attrs["data-name"] === "inner-onclick")!;
    // Only the outer card is a stop: arrows never land on an inner duplicate, OK clicks the card.
    expect(p.on()).toBe(card);
    p.key("ArrowRight");
    expect(p.on()).toBe(card);
    p.key("Enter");
    expect(card.clicks).toBe(1);
    expect(innerHref.clicks).toBe(0);
    expect(innerOnclick.clicks).toBe(0);
  });

  test('an inner tabindex="-1" duplicate link never takes the ring from its focusable card', () => {
    const p = cardRig(
      page([
        {
          t: "div",
          a: { role: "button", tabindex: "0", "data-name": "card" },
          r: [300, 300, 200, 100],
          c: [
            // An inner copy inside the card, even at the spot nearest the viewport middle.
            {
              t: "a",
              a: { href: "/watch/42", tabindex: "-1", "data-name": "inner-href" },
              r: [400, 300, 100, 100],
              x: "Title",
            },
          ],
        },
      ]),
    );
    const card = p.page.all.find((e) => e.attrs["data-name"] === "card")!;
    const inner = p.page.all.find((e) => e.attrs["data-name"] === "inner-href")!;
    expect(p.on()).toBe(card);
    p.key("Enter");
    expect(card.clicks).toBe(1);
    expect(inner.clicks).toBe(0);
  });

  test("rail pagination: at a horizontal card rail's end, Right pages with the rail's own Next button", () => {
    const cards: SnapNode[] = Array.from({ length: 3 }, (_, i) => ({
      t: "div",
      a: { "data-navigation-href": `/watch/${i}`, "data-name": `card-${i}` },
      r: [100 + i * 300, 100, 250, 150],
      // Modern streaming cards carry an inner duplicate link; it must not become a stop or skew rail paging.
      c: [
        {
          t: "a",
          a: { href: `/watch/${i}`, tabindex: "-1", class: "inner" },
          r: [100 + i * 300, 100, 250, 150],
          x: `Title ${i}`,
        },
      ],
    }));
    const p = cardRig(
      page([
        {
          t: "div",
          a: { class: "rail", "data-name": "rail" },
          r: [0, 100, 1000, 150],
          c: [
            ...cards,
            {
              t: "button",
              a: { class: "next", "data-name": "next" },
              r: [950, 100, 50, 150],
              x: "Next",
            },
          ],
        },
      ]),
      { rows: { row: ".rail", next: ".next", prev: ".prev" } },
    );
    const next = p.page.all.find((e) => e.attrs["data-name"] === "next")!;
    const before = next.clicks;
    // Walk to the last card on screen, then one more Right pages the rail.
    for (let i = 0; i < 3; i++) p.key("ArrowRight");
    p.key("ArrowRight");
    p.wait(750);
    expect(next.clicks).toBeGreaterThan(before);
  });
});

describe("DOM fullscreen", () => {
  const twoCards = page([
    {
      t: "div",
      a: { role: "button", tabindex: "0", "data-name": "a" },
      r: [100, 100, 200, 100],
      x: "A",
    },
    {
      t: "div",
      a: { role: "button", tabindex: "0", "data-name": "b" },
      r: [500, 100, 200, 100],
      x: "B",
    },
  ]);

  test("the focus ring hides automatically while an element is in DOM fullscreen and restores on exit", () => {
    const p = cardRig(twoCards);
    expect(p.ring.style.display).toBe("block");
    const held = p.on();
    expect(held).toBeDefined();

    // An element enters DOM fullscreen.
    (p.page.doc as { fullscreenElement?: unknown }).fullscreenElement = p.page.root;
    p.fire("fullscreenchange", null);
    expect(p.ring.style.display).toBe("none");

    // Keys in fullscreen don't move or re-show the ring.
    p.key("ArrowDown");
    p.key("ArrowRight");
    expect(p.ring.style.display).toBe("none");

    // Exit fullscreen: the ring returns where it was.
    (p.page.doc as { fullscreenElement?: unknown }).fullscreenElement = null;
    p.fire("fullscreenchange", null);
    expect(p.ring.style.display).toBe("block");
    expect(p.on()).toBe(held);
  });

  test("webkitfullscreenchange (and webkitFullscreenElement) is honoured too", () => {
    const p = cardRig(twoCards);
    expect(p.ring.style.display).toBe("block");
    (p.page.doc as { webkitFullscreenElement?: unknown }).webkitFullscreenElement = p.page.root;
    p.fire("webkitfullscreenchange", null);
    expect(p.ring.style.display).toBe("none");
    (p.page.doc as { webkitFullscreenElement?: unknown }).webkitFullscreenElement = null;
    p.fire("webkitfullscreenchange", null);
    expect(p.ring.style.display).toBe("block");
  });
});

describe("in-place Re-scan focus update (no reload)", () => {
  test("updatePageFocusScript refreshes selectors and layout on a live page without duplicating listeners", () => {
    const p = cardRig(
      page([
        {
          t: "div",
          a: { class: "custom-tile", "data-name": "tile" },
          r: [300, 300, 200, 100],
          c: [{ t: "span", r: [300, 300, 200, 100], x: "Custom" }],
        },
      ]),
    );
    // Before Re-scan: plain div.custom-tile is not a focus target.
    expect(p.ring.style.display).toBe("none");

    // Apply refreshed selectors in place without reloading.
    p.run(updatePageFocusScript([".custom-tile"], {}));
    expect(p.ring.style.display).toBe("block");
    const tile = p.page.all.find((e) => e.attrs.class === "custom-tile")!;
    p.key("Enter");
    // Exactly one click (no duplicate keydown listeners installed).
    expect(tile.clicks).toBe(1);
  });
});
