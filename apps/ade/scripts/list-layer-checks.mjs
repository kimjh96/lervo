// The conversation list's layer checks, which `check-main-area.mjs` runs. Between the scroller and
// its rows, nothing may take what makes WebKit draw the whole list as a layer of its own: a
// transform, an opacity, a filter, `will-change`, or an animation. WebKit in macOS 26.5.1 kept the
// tiles of each such layer after it was dropped, so a busy conversation in ADE 0.27.12 grew the
// window by about 14 MB for each row of tiles, to 11.4 GB in 55 minutes (pli_6e4f7888).
//
// Each mounted row is a layer of its own, which keeps the rows out of the scroller's own
// tiles, as wide as the window (pli_2e6bc861).
//
// While two views cross, WebKit held a picture as large as the view for a positioned pane and for
// the scroller's bottom fade, in each of the two (pli_9aee6583). So the pane is not positioned, and
// the scroller fades only above its live end, where rows lie at the view's bottom edge.
//
// A new height for a box in the scroller made WebKit draw every tile of the window again, and a page
// that can scroll keeps tiles drawn around the window (pli_2e6bc861). So the list's length is where
// a mark at its end stands, never the list's own height, and the page does not scroll.
//
// Drawn into its row, a reply that grows made a new picture as large as itself every few letters, so
// while it grows each of its blocks, and each item of its lists, is a layer too (pli_2e6bc861).
//
// The headless WebKit does not show the growth itself; the `busy-conversation` scenario of
// `measure-webview.mjs` measures it in the real window.
/* global document, getComputedStyle, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

/** The frames an opening is followed for: past the list's arrival (`motion.duration.enter`). */
const FRAMES = 40;
/** Longer than the window's own arrival, so the list then arrives by itself. */
const WINDOW_ARRIVED_MS = 600;

/**
 * Follows each frame and names what made a box between the scroller and a row a layer. `arrived`
 * says whether an animation ran on the scroller, without which an opening proves nothing.
 */
const followLayers = (page, act) =>
  page.evaluate(
    ([source, count]) =>
      new Promise((done) => {
        const found = new Set();
        let arrived = false;
        let read = 0;
        const plain = {
          transform: "none",
          translate: "none",
          scale: "none",
          rotate: "none",
          opacity: "1",
          filter: "none",
          willChange: "auto",
        };
        let left = count;
        const tick = () => {
          const log = document.querySelector('[role="log"]');
          const row = log?.querySelector("[data-index]") ?? null;
          if (log !== null && log.getAnimations().length > 0) arrived = true;
          if (row !== null) read += 1;
          for (let box = row?.parentElement ?? log; box !== log; box = box.parentElement) {
            const style = getComputedStyle(box);
            for (const [name, value] of Object.entries(plain))
              if (style[name] !== value) found.add(`${name}: ${style[name]}`);
            for (const animation of box.getAnimations())
              found.add(`animation: ${animation.animationName ?? "script"}`);
          }
          left -= 1;
          if (left === 0) done({ found: [...found], arrived, read });
          else requestAnimationFrame(tick);
        };
        new Function(source)();
        requestAnimationFrame(tick);
      }),
    [act, FRAMES],
  );

/**
 * Opens a conversation and answers what its scroller said of the live end from its first commit to
 * its rest, in order. An observer hears each commit, so a change that no frame painted counts too.
 */
const liveWhileOpening = async (page, messages, theme) => {
  await page.evaluate(
    ([shown, mode]) => {
      const said = [];
      globalThis.__liveSaid = said;
      new MutationObserver(() => {
        const log = document.querySelector('[role="log"]');
        if (log === null) return;
        const live = log.dataset.live === "true";
        if (said.at(-1) !== live) said.push(live);
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-live"],
      });
      globalThis.__mainArea.show(shown, mode);
    },
    [messages, theme],
  );
  await page.waitForSelector('[role="log"][data-live="true"] [data-index]');
  await settle(page);
  return page.evaluate(() => globalThis.__liveSaid);
};

/** The mounted rows, and those among them that are not a layer of their own. */
const plainRows = (page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll('[role="log"] [data-index]')];
    return {
      rows: rows.length,
      plain: rows.filter((row) => getComputedStyle(row).willChange !== "transform").length,
    };
  });

/**
 * What the view draws as large as itself: the pane's position and the scroller's fade. `under` is
 * how far the last row reaches into the fade's room at the view's bottom edge.
 */
const largePictures = (page) =>
  page.evaluate(() => {
    const log = document.querySelector('[role="log"]');
    const pane = log.parentElement.parentElement;
    const fade = Number.parseFloat(getComputedStyle(log).getPropertyValue("--space-24"));
    const last = [...log.querySelectorAll("[data-index]")].at(-1).getBoundingClientRect();
    return {
      position: getComputedStyle(pane).position,
      mask: getComputedStyle(log).maskImage,
      under: last.bottom - (log.getBoundingClientRect().bottom - fade),
    };
  });

/** The list's own height, how far its log scrolls, and where the mark at its end stands. */
const listLength = (page) =>
  page.evaluate(() => {
    const log = document.querySelector('[role="log"]');
    const list = log.querySelector("[data-placed]");
    const end = log.querySelector("[data-list-end]").getBoundingClientRect().bottom;
    return {
      height: list.getBoundingClientRect().height,
      scrolls: log.scrollHeight,
      end: end - log.getBoundingClientRect().top + log.scrollTop,
      page: getComputedStyle(document.documentElement).overflowY,
    };
  });

/** Items few enough that one more drops none: the app's window holds 600 (`MAX_WINDOW_ITEMS`). */
const HELD_ITEMS = 100;

/** A reply's text as it grows: every kind of block an agent mostly writes, with a list's items. */
const GROWN =
  "\n\nA second paragraph.\n\n- The first item\n- The second item\n\nThe last paragraph.";
/** What `GROWN` ends with, which shows once all of it does. */
const GROWN_END = "The last paragraph.";
/** Its items, by which a row that holds the growing reply is known. */
const GROWN_ITEMS = 2;

/** The boxes inside the row at `place` that are layers, and the reply's parts that should be. */
const layersInRow = (page, place) =>
  page.evaluate((at) => {
    const row = document.querySelector(`[role="log"] [data-index="${at}"]`);
    const layer = (box) => getComputedStyle(box).willChange === "transform";
    const items = [...row.querySelectorAll("li")];
    const blocks = [...(items[0]?.parentElement.parentElement.children ?? [])];
    return {
      items: items.length,
      drawnWithRow: [...blocks, ...items].filter((box) => !layer(box)).map((box) => box.tagName),
      layers: [...row.querySelectorAll("*")].filter(layer).length,
    };
  }, place);

/** How far the reader goes up: past the live end, and far enough that rows run under the dock. */
const READ_UP_PX = 400;

export const listLayerChecks = (theme, messages) => [
  [
    `a view draws no picture as large as itself at its live end, and fades above it, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([shown, mode]) => globalThis.__mainArea.show(shown, mode),
        [messages, theme],
      );
      await page.waitForSelector('[role="log"][data-live="true"] [data-index]');
      const end = await largePictures(page);
      assert.equal(end.position, "static", `${theme}: the pane is positioned`);
      assert.equal(end.mask, "none", `${theme}: the scroller is masked at its live end`);
      assert.ok(end.under <= 0, `${theme}: a row lies ${end.under} px into the fade at the end`);
      await page.evaluate((up) => {
        document.querySelector('[role="log"]').scrollTop -= up;
      }, READ_UP_PX);
      await page.waitForSelector('[role="log"]:not([data-live])');
      const above = await largePictures(page);
      assert.notEqual(above.mask, "none", `${theme}: nothing fades above the live end`);
      assert.ok(above.under > 0, `${theme}: no row lies at the view's bottom edge`);
    },
  ],
  [
    `a conversation that opens at its live end never says it left it, in ${theme}`,
    async (page) => {
      const said = await liveWhileOpening(page, HELD_ITEMS, theme);
      assert.ok(said.includes(true), `${theme}: the conversation never said it was live`);
      const after = said.slice(said.indexOf(true));
      assert.deepEqual(after, [true], `${theme}: the live end went off and on as it opened`);
    },
  ],
  [
    `a message that arrives moves the list's end and no box's height, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([shown, mode]) => globalThis.__mainArea.show(shown, mode),
        [HELD_ITEMS, theme],
      );
      await page.waitForSelector('[role="log"][data-live="true"] [data-index]');
      // The rows above land first, and the place of the earlier page's line closes with the last.
      await settle(page);
      const before = await listLength(page);
      await page.evaluate((at) => globalThis.__mainArea.arrive("message", at), HELD_ITEMS + 1);
      await page.waitForSelector(`[role="log"][data-live="true"] [data-index="${HELD_ITEMS}"]`);
      const after = await listLength(page);
      assert.ok(after.scrolls > before.scrolls, `${theme}: the list grew no longer`);
      assert.equal(after.height, before.height, `${theme}: the list's own height changed`);
      // A log's scroll length is whole pixels.
      for (const { scrolls, end } of [before, after])
        assert.ok(Math.abs(scrolls - end) <= 1, `${theme}: scrolls ${scrolls} px, ends at ${end}`);
      assert.equal(after.page, "hidden", `${theme}: the page around the panes scrolls`);
    },
  ],
  [
    `each mounted row is a layer of its own, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([shown, mode]) => globalThis.__mainArea.show(shown, mode),
        [messages, theme],
      );
      await page.waitForSelector('[role="log"] [data-index]');
      const { rows, plain } = await plainRows(page);
      assert.equal(plain, 0, `${theme}: ${plain} of ${rows} rows are drawn into the scroller`);
    },
  ],
  [
    `a reply draws each block and list item by itself while it grows, and not after, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([shown, mode]) => globalThis.__mainArea.show(shown, mode),
        [HELD_ITEMS, theme],
      );
      await page.waitForSelector('[role="log"][data-live="true"] [data-index]');
      await settle(page);
      await page.evaluate(
        ([at, text]) => {
          globalThis.__mainArea.arrive("growing", at);
          globalThis.__mainArea.grow(at, text);
        },
        [HELD_ITEMS + 1, GROWN],
      );
      await page.waitForSelector(`[data-index="${HELD_ITEMS}"] >> text=${GROWN_END}`);
      const growing = await layersInRow(page, HELD_ITEMS);
      assert.equal(growing.items, GROWN_ITEMS, `${theme}: the list did not grow`);
      assert.deepEqual(growing.drawnWithRow, [], `${theme}: parts are drawn with the whole reply`);
      // The whole reply comes in the place of the one that grew.
      await page.evaluate((at) => globalThis.__mainArea.arrive("reply", at), HELD_ITEMS + 1);
      await settle(page);
      const { layers } = await layersInRow(page, HELD_ITEMS);
      assert.equal(layers, 0, `${theme}: ${layers} parts of a reply at rest are layers`);
    },
  ],
  [
    `a conversation that arrives on its own never makes its list a layer, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([shown, mode]) => globalThis.__mainArea.show(shown, mode, undefined, true),
        [messages, theme],
      );
      await page.waitForTimeout(WINDOW_ARRIVED_MS);
      const { found, arrived, read } = await followLayers(
        page,
        `globalThis.__mainArea.deliver(${JSON.stringify(messages)})`,
      );
      assert.ok(read > 0, `${theme}: no row showed`);
      assert.deepEqual(found, [], `${theme}: the list is a layer by ${found.join(", ")}`);
      assert.ok(arrived, `${theme}: the conversation did not arrive on its own`);
    },
  ],
];
