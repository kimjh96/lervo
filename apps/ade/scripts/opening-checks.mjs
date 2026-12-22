// What a person sees as a conversation opens (`check-main-area.mjs` runs these). The pane names the
// wait only after `motion.duration.wait`, and the conversation comes in the same place. A window
// that landed sooner once left the empty wait mounted for `motion.duration.dwell`, as content
// already seen, so "Opening the conversation" came up over the messages 300 ms after the opening
// and stayed until about 1 s (scroll scene 14 in the real window, pli_9713a311).
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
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
          });
          // A slow machine still reads as long after the landing as a fast one.
          if (landed !== null && performance.now() - landed > until - lands) done(frames);
          else requestAnimationFrame(read);
        };
        globalThis.__mainArea.open(mode);
        setTimeout(() => {
          globalThis.__mainArea.deliver(count);
          landed = performance.now();
        }, lands);
        requestAnimationFrame(read);
      }),
    [theme, messages, afterMs, FOLLOWED_MS],
  );

export const openingChecks = (theme, messages) => [
  ...LANDS.map(({ when, afterMs, named }) => [
    `a conversation that lands ${when} has no opening words left over it, in ${theme}`,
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
    },
  ]),
];
