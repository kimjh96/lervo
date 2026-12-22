// What a person sees as a conversation opens (`check-main-area.mjs` runs these). The pane names the
// wait only after `motion.duration.wait`, and the conversation comes in the same place. A window
// that landed sooner once left the empty wait mounted for `motion.duration.dwell`, as content
// already seen, so "Opening the conversation" came up over the messages 300 ms after the opening
// and stayed until about 1 s (scroll scene 14 in the real window, pli_9713a311). The list once showed
// before it had come to its end, 22 px short of it for a frame, and read its first place as the top,
// so each opening loaded an earlier page too.
/* global document, DOMMatrix, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Before the wait is named (300 ms), as a kept page lands, and well after its words are whole. */
const LANDS = [
  { when: "before its wait is named", afterMs: 100, named: false },
  { when: "after its wait is named", afterMs: 700, named: true },
];
/** Past the wait's 300 ms, the dwell's 800 ms, and a fade, from the opening on. */
const FOLLOWED_MS = 1500;

/** Opens a conversation, brings its window after `afterMs`, and reads every frame. */
const followOpening = (page, theme, messages, afterMs) =>
  page.evaluate(
    ([mode, count, lands, until]) =>
      new Promise((done) => {
        const painted = (element) => {
          let opacity = 1;
          for (let box = element; box !== null; box = box.parentElement)
            opacity *= Number(getComputedStyle(box).opacity);
          return opacity;
        };
        const most = (elements) => Math.max(0, ...elements.map(painted));
        // Where the last row ends in the view, once the list shows; null before.
        const end = () => {
          const list = document.querySelector('main [role="log"] > *');
          const rows = [...(list?.querySelectorAll("[data-index]") ?? [])];
          if (rows.length === 0 || getComputedStyle(list).visibility === "hidden") return null;
          if (painted(list) === 0) return null;
          const last = rows.reduce((a, b) => (+a.dataset.index > +b.dataset.index ? a : b));
          const log = list.parentElement;
          // The list rises into its place as it fades in; that is its entrance, not a wrong place.
          const rise = new DOMMatrix(getComputedStyle(list).transform).m42;
          return last.getBoundingClientRect().bottom - rise - log.getBoundingClientRect().top;
        };
        const start = performance.now();
        const frames = [];
        let landed = null;
        const read = () => {
          const words = [...document.querySelectorAll('main [role="status"] [data-layer] *')];
          const jump = [...document.querySelectorAll('main [data-arrival="rise"] button')];
          frames.push({
            at: Math.round(performance.now() - start),
            landed: landed !== null,
            words: most(words),
            // Words that stay, as opposed to those already on their way out.
            stay: words.some((element) => element.closest("[data-leaving]") === null),
            jump: most(jump),
            end: end(),
          });
          // A slow machine still reads as long after the landing as a fast one.
          if (landed !== null && performance.now() - landed > until - lands) done(frames);
          else requestAnimationFrame(read);
        };
        globalThis.__mainArea.open(mode);
        setTimeout(() => {
          globalThis.__mainArea.deliverPage(count);
          landed = performance.now();
        }, lands);
        requestAnimationFrame(read);
      }),
    [theme, messages, afterMs, FOLLOWED_MS],
  );

export const openingChecks = (theme, messages) => [
  ...LANDS.map(({ when, afterMs, named }) => [
    `a conversation that lands ${when} shows whole at its end, with no opening words left over it, in ${theme}`,
    async (page) => {
      const frames = await followOpening(page, theme, messages, afterMs);
      const before = frames.filter((frame) => !frame.landed);
      const after = frames.filter((frame) => frame.landed);
      assert.equal(
        before.some((frame) => frame.words > 0.9),
        named,
        `${theme}: the wait was ${named ? "never" : "already"} named when the window landed`,
      );
      const over = after.filter((frame) => (named ? frame.stay : frame.words > 0));
      assert.equal(
        over.length,
        0,
        `${theme}: the opening words stay over the messages in ${over.length} frames, ${over[0]?.at} to ${over.at(-1)?.at} ms after the opening`,
      );
      const jump = after.filter((frame) => frame.jump > 0);
      assert.equal(
        jump.length,
        0,
        `${theme}: "Jump to latest" shows at the end in ${jump.length} frames, from ${jump[0]?.at} ms`,
      );
      const shown = after.filter((frame) => frame.end !== null);
      const rest = shown.at(-1)?.end;
      assert.ok(rest !== undefined, `${theme}: the conversation never showed`);
      const off = shown.filter((frame) => Math.abs(frame.end - rest) > 1);
      assert.equal(
        off.length,
        0,
        `${theme}: the newest row shows away from its place in ${off.length} frames, by ${Math.round((off[0]?.end ?? rest) - rest)} px at ${off[0]?.at} ms`,
      );
      assert.equal(
        await page.evaluate(() => globalThis.__mainArea.asked()),
        0,
        `${theme}: opening asked for an earlier page that nobody had scrolled to`,
      );
    },
  ]),
];
