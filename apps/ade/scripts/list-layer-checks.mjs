// The conversation list's layer checks, which `check-main-area.mjs` runs. Between the scroller and
// its rows, nothing may take what makes WebKit draw the whole list as a layer of its own: a
// transform, an opacity, a filter, `will-change`, or an animation. WebKit in macOS 26.5.1 kept the
// tiles of each such layer after it was dropped, so a busy conversation in ADE 0.27.12 grew the
// window by about 14 MB for each row of tiles, to 11.4 GB in 55 minutes (pli_6e4f7888).
//
// Each mounted row is a layer of its own, which keeps the rows out of the scroller's own
// tiles, as wide as the window (pli_2e6bc861).
//
// The headless WebKit does not show the growth itself; the `busy-conversation` scenario of
// `measure-webview.mjs` measures it in the real window.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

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

/** The mounted rows, and those among them that are not a layer of their own. */
const plainRows = (page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll('[role="log"] [data-index]')];
    return {
      rows: rows.length,
      plain: rows.filter((row) => getComputedStyle(row).willChange !== "transform").length,
    };
  });

export const listLayerChecks = (theme, messages) => [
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
