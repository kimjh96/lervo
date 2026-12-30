// How many rows one task mounts as many come to the live end at once (`check-main-area.mjs` runs
// these): a full window that opens, and the pages of agents that join. It counts rows, not time, so
// a loaded machine does not decide it.
/* global Element, MutationObserver, document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** The pages of a full window (`MAX_WINDOW_ITEMS`), and the agents whose pages join at once. */
const FULL_PAGES = 6;
const JOINING = 5;
/**
 * The most rows one task may mount: a view's, the overscan on both sides, and the few measured in a
 * frame (`measure-above.ts`). The list of `c56bbf13e` mounted every row above the view in one, and
 * a window of 600 held the frame for about 0.4 s (pli_e67cf4bc).
 */
const MOUNTED_MOST = 60;
/** How long the rows above may take to be measured, in ms: many slow frames. */
const MEASURED_MS = 20_000;

/**
 * What brings many rows to the live end at once: the view it brings them to, whose rows all stay in
 * the list, the call that does, and how many rows the list has once every one of them came.
 */
const MANY = {
  "a full window opens": {
    from: ["open"],
    bring: ["readBack", FULL_PAGES, 0, FULL_PAGES],
    all: 600,
  },
  "the pages of five agents join": { from: ["show", 20], bring: ["joinPages", JOINING], all: 310 },
};

/**
 * Brings many rows to the live end at once. Once all came and were mounted at some time, or the time
 * was over, answers how many rows the list has, the most any one task mounted, how many were mounted
 * at some time, and the farthest above its end the view stood in any frame that showed rows. Rows
 * are counted as they mount, not by their index, which moves as others join before them.
 */
const mountMany = (page, theme, { from, bring, all }) =>
  page.evaluate(
    ([mode, before, call, whole, limit]) =>
      new Promise((done) => {
        const ROW = "[data-index]";
        let mounted = 0;
        let most = 0;
        const within = (node) =>
          node instanceof Element
            ? [...(node.matches(ROW) ? [node] : []), ...node.querySelectorAll(ROW)]
            : [];
        new MutationObserver((changes) => {
          const added = new Set(
            changes.flatMap(({ addedNodes }) => [...addedNodes].flatMap(within)),
          );
          most = Math.max(most, added.size);
          mounted += added.size;
        }).observe(document.body, { childList: true, subtree: true });
        globalThis.__mainArea[before[0]](...before.slice(1), mode);
        const start = performance.now();
        let off = 0;
        globalThis.__mainArea[call[0]](...call.slice(1));
        const wait = () => {
          const rows = Number([...document.querySelectorAll(ROW)].at(-1)?.dataset.index ?? -1) + 1;
          const log = document.querySelector('main [role="log"]');
          if (rows > 0 && getComputedStyle(log.firstElementChild).visibility !== "hidden")
            off = Math.max(off, log.scrollHeight - log.clientHeight - log.scrollTop);
          if ((rows < whole || mounted < rows) && performance.now() - start < limit)
            return requestAnimationFrame(wait);
          done({ rows, most, mounted, off });
        };
        requestAnimationFrame(wait);
      }),
    [theme, from, bring, all, MEASURED_MS],
  );

export const mountedRowsChecks = (theme) =>
  Object.entries(MANY).map(([what, scene]) => [
    `the rows above the view are measured a few at a time when ${what}, in ${theme}`,
    async (page) => {
      const { rows, most, mounted, off } = await mountMany(page, theme, scene);
      assert.equal(rows, scene.all, `${theme}: the list has ${rows} rows`);
      assert.ok(most <= MOUNTED_MOST, `${theme}: one task mounted ${most} rows`);
      assert.ok(mounted >= rows, `${theme}: only ${mounted} of ${rows} rows were measured`);
      assert.ok(off <= 1, `${theme}: the view stood ${off} px above the end`);
    },
  ]);
