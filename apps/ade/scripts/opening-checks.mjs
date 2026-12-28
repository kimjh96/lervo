// What a person sees as a conversation opens (`check-main-area.mjs` runs these). The pane names the
// wait only after `motion.duration.wait`, and the conversation comes in the same place. A window
// that landed sooner once left the empty wait mounted for `motion.duration.dwell`, as content
// already seen, so "Opening the conversation" came up over the messages 300 ms after the opening
// and stayed until about 1 s (scroll scene 14 in the real window, pli_9713a311). The list once showed
// before it had come to its end, 22 px short of it for a frame, and read its first place as the top,
// so each opening loaded an earlier page too. It then waited for its end to hold still, so one opened
// while a reply grew each frame stayed hidden until the reply stopped (pli_4b6e6082). While the wait
// left, its place closed over about ten frames, and WebKit drew the whole window again in each
// (pli_6a41303f); the headless WebKit does not show that, so the check reads the motions instead.
/* global document, Element, getComputedStyle, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Before the wait is named (300 ms), as a kept page lands, and well after its words are whole. */
const LANDS = [
  { when: "before its wait is named", afterMs: 100, named: false },
  { when: "after its wait is named", afterMs: 700, named: true },
  { when: "with rows part of a pixel taller", afterMs: 100, named: false, tallerPx: 0.6 },
  // The rows it opens with fill the view by their estimates and lie shorter than it, so the list
  // must wait for the rows above them, which would push it down.
  {
    when: "with rows far shorter than their estimates",
    afterMs: 100,
    named: false,
    brings: ["readBack", 6, 0, 6, `\`\`\`json\n${"[0,1,2,3],".repeat(2000)}\n\`\`\``],
    height: 1000,
  },
];
/**
 * Makes each row taller by part of a pixel, as some fonts do. WebKit scrolls to whole pixels, so
 * each height corrected above the view then leaves it up to a pixel short of the end, which the list
 * makes up for only by going there again (Linux CI, `ef9b068aa`).
 */
const TALLER = (px) => `[data-index]::after { content: ""; display: block; height: ${px}px; }`;
/** Past the wait's 300 ms, the dwell's 800 ms, and a fade, from the opening on. */
const FOLLOWED_MS = 1500;

/**
 * Where a row belongs, from its `place` in the last frame and how far the list's end then stood
 * `off` the view's. A scroll rests on whole pixels, so that frame is itself up to half a pixel off:
 * judged by it as it stood, a frame half a pixel off the other way was 1.01 px off (Linux CI,
 * `3a88c4ae9`; 2 of 80 openings in Verdana, 0.53 px and 0.48 px the other way).
 */
const belongs = (theme, place, off) => {
  assert.ok(Math.abs(off) <= 1, `${theme}: the list's end rests ${off} px from the view's`);
  return place - off;
};

/** Opens a conversation, brings its window by the call `brings` after `afterMs`, and reads every frame. */
const followOpening = (page, theme, brings, afterMs) =>
  page.evaluate(
    ([mode, [call, ...given], lands, until]) =>
      new Promise((done) => {
        const painted = (element) => {
          let opacity = 1;
          for (let box = element; box !== null; box = box.parentElement)
            opacity *= Number(getComputedStyle(box).opacity);
          return opacity;
        };
        const most = (elements) => Math.max(0, ...elements.map(painted));
        // Whether the wait's place, or a place in it, is changing its size.
        const resizes = (wait) =>
          (wait.closest("[data-layer]")?.parentElement ?? wait)
            .getAnimations({ subtree: true })
            .some((motion) =>
              motion.effect.getKeyframes().some((key) => "height" in key || "width" in key),
            );
        // Where the last row ends in the view, once the list shows, and how far the list's end then
        // stands from the view's; null before.
        const end = () => {
          const list = document.querySelector('main [role="log"] > *');
          const rows = [...(list?.querySelectorAll("[data-index]") ?? [])];
          if (rows.length === 0 || getComputedStyle(list).visibility === "hidden") return null;
          if (painted(list) === 0) return null;
          const last = rows.reduce((a, b) => (+a.dataset.index > +b.dataset.index ? a : b));
          const log = list.parentElement;
          // In the view, which rises as it fades in: that is its entrance, not a wrong place.
          const view = log.getBoundingClientRect();
          return {
            place: last.getBoundingClientRect().bottom - view.top,
            off: list.querySelector("[data-list-end]").getBoundingClientRect().bottom - view.bottom,
          };
        };
        const start = performance.now();
        const frames = [];
        let landed = null;
        const read = () => {
          const waits = [...document.querySelectorAll('main [role="status"]')];
          const words = [...document.querySelectorAll('main [role="status"] [data-layer] *')];
          const jump = [...document.querySelectorAll('main [data-arrival="rise"] button')];
          frames.push({
            at: Math.round(performance.now() - start),
            landed: landed !== null,
            waits: waits.length > 0,
            resizes: waits.some(resizes),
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
          globalThis.__mainArea[call](...given);
          landed = performance.now();
        }, lands);
        requestAnimationFrame(read);
      }),
    [theme, brings, afterMs, FOLLOWED_MS],
  );

/** What a working agent brings each frame while a conversation opens. */
const BUSY = { "a reply grows": "grow", "a tool line arrives": "arrive" };
/** How long the agent keeps working after the window lands, in ms. */
const BUSY_MS = 1000;
/** The longest the list may stay hidden after its window lands, in ms: a few slow frames. */
const HIDDEN_MS = 300;

/**
 * Opens a conversation whose agent works each frame from the landing on, and reads every frame.
 * Answers how long after the landing the list first showed, or null, and how far above its end the
 * view stood in the worst frame from then on.
 */
const openWhileBusy = (page, theme, messages, kind) =>
  page.evaluate(
    ([mode, count, change, until]) =>
      new Promise((done) => {
        globalThis.__mainArea.open(mode);
        setTimeout(() => {
          globalThis.__mainArea.deliverPage(count);
          let at = 20_000;
          if (change === "grow") globalThis.__mainArea.arrive("growing", at);
          const landed = performance.now();
          let shown = null;
          let off = 0;
          const frame = () => {
            const passed = performance.now() - landed;
            const log = document.querySelector('main [role="log"]');
            const list = log?.firstElementChild;
            const shows =
              list?.querySelector("[data-index]") != null &&
              getComputedStyle(list).visibility !== "hidden";
            if (shows) {
              shown ??= Math.round(passed);
              off = Math.max(off, log.scrollHeight - log.clientHeight - log.scrollTop);
            }
            if (passed > until) return done({ shown, off });
            if (change === "grow") globalThis.__mainArea.grow(at);
            else globalThis.__mainArea.arrive("tool", (at += 1));
            requestAnimationFrame(frame);
          };
          frame();
        }, 100);
      }),
    [theme, messages, kind, BUSY_MS],
  );

/** The agents that had joined the conversation opened. */
const JOINED = 2;
/** How long each part of what it opens with stands before the next lands, in ms. */
const PART_MS = 80;

/**
 * Opens a conversation that others had joined, whose attach repeats a growing reply before the
 * lead's page and then theirs land. Answers, for each frame that shows rows, what each row in the
 * view says and where it stands, by how many rows come after it: rows still land before the first.
 */
const openByPart = (page, theme, messages) =>
  page.evaluate(
    ([mode, joined, parts, stands, until]) =>
      new Promise((done) => {
        const frames = [];
        const start = performance.now();
        globalThis.__mainArea.open(mode, joined);
        let landed = null;
        // Each part lands after a frame painted without it, however slow the machine is.
        const land = async () => {
          for (const [call, ...given] of parts) {
            await new Promise((after) => setTimeout(after, stands));
            await new Promise((painted) =>
              requestAnimationFrame(() => requestAnimationFrame(painted)),
            );
            globalThis.__mainArea[call](...given);
          }
          landed = performance.now();
        };
        void land();
        const read = () => {
          const log = document.querySelector('main [role="log"]');
          const list = log?.firstElementChild;
          const rows = [...(list?.querySelectorAll("[data-index]") ?? [])];
          if (rows.length > 0 && getComputedStyle(list).visibility !== "hidden") {
            const view = log.getBoundingClientRect();
            const inView = rows
              .map((row) => [+row.dataset.index, row.getBoundingClientRect(), row.textContent])
              .filter(([, box]) => box.bottom > view.top && box.top < view.bottom);
            const last = Math.max(...rows.map((row) => +row.dataset.index));
            frames.push({
              at: Math.round(performance.now() - start),
              off:
                list.querySelector("[data-list-end]").getBoundingClientRect().bottom - view.bottom,
              shown: inView.map(([index, box, says]) => ({
                after: last - index,
                says,
                top: box.top - view.top,
                whole: box.top > view.top + 1,
              })),
            });
          }
          if (landed !== null && performance.now() - landed > until) done(frames);
          else requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
      }),
    [
      theme,
      JOINED,
      [["repeatGrowing"], ["deliverPage", messages], ["joinPages", JOINED]],
      PART_MS,
      FOLLOWED_MS,
    ],
  );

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

export const openingChecks = (theme, messages) => [
  [
    `a conversation that others had joined shows once, with every page it opens with, in ${theme}`,
    async (page) => {
      const frames = await openByPart(page, theme, messages);
      const rest = frames.at(-1);
      assert.ok(rest !== undefined, `${theme}: the conversation never showed`);
      const places = new Map(
        rest.shown.map(({ after, top }) => [after, belongs(theme, top, rest.off)]),
      );
      const lacks = ({ shown }) =>
        rest.shown.filter(
          ({ after, says, whole }) =>
            whole && shown.find((row) => row.after === after)?.says !== says,
        );
      const early = frames.filter((frame) => lacks(frame).length > 0);
      assert.equal(
        early.length,
        0,
        `${theme}: ${early.length} frames lack ${early[0] && lacks(early[0]).length} of the ${rest.shown.length} rows in view, from ${early[0]?.at} ms`,
      );
      const off = ({ shown }) =>
        Math.max(
          0,
          ...shown.map(({ after, top }) => Math.abs(top - (places.get(after) ?? Infinity))),
        );
      const moved = frames.filter((frame) => off(frame) > 1);
      assert.equal(
        moved.length,
        0,
        `${theme}: a row shows away from its place in ${moved.length} frames, by ${Math.max(0, ...moved.map(off)).toFixed(2)} px at most, from ${moved[0]?.at} ms`,
      );
    },
  ],
  ...Object.entries(BUSY).flatMap(([what, kind]) =>
    [1, messages].map((count) => [
      `a conversation of ${count} messages opened while ${what} each frame shows at its end, in ${theme}`,
      async (page) => {
        const { shown, off } = await openWhileBusy(page, theme, count, kind);
        assert.ok(shown !== null, `${theme}: the list stayed hidden for ${BUSY_MS} ms`);
        assert.ok(shown <= HIDDEN_MS, `${theme}: the list stayed hidden for ${shown} ms`);
        assert.ok(off <= 1, `${theme}: the view stood ${off} px above the end`);
      },
    ]),
  ),
  ...Object.entries(MANY).map(([what, scene]) => [
    `the rows above the view are measured a few at a time when ${what}, in ${theme}`,
    async (page) => {
      const { rows, most, mounted, off } = await mountMany(page, theme, scene);
      assert.equal(rows, scene.all, `${theme}: the list has ${rows} rows`);
      assert.ok(most <= MOUNTED_MOST, `${theme}: one task mounted ${most} rows`);
      assert.ok(mounted >= rows, `${theme}: only ${mounted} of ${rows} rows were measured`);
      assert.ok(off <= 1, `${theme}: the view stood ${off} px above the end`);
    },
  ]),
  ...LANDS.map(({ when, afterMs, named, tallerPx, height, brings }) => [
    `a conversation that lands ${when} shows whole at its end, with no opening words left over it, in ${theme}`,
    async (page) => {
      if (tallerPx !== undefined) await page.addStyleTag({ content: TALLER(tallerPx) });
      if (height !== undefined) await page.setViewportSize({ ...page.viewportSize(), height });
      const lands = brings ?? ["deliverPage", messages];
      const frames = await followOpening(page, theme, lands, afterMs);
      const before = frames.filter((frame) => !frame.landed);
      const after = frames.filter((frame) => frame.landed);
      assert.equal(
        before.some((frame) => frame.words > 0.9),
        named,
        `${theme}: the wait was ${named ? "never" : "already"} named when the window landed`,
      );
      assert.ok(
        before.some((frame) => frame.waits),
        `${theme}: no wait was found, so its place was not followed`,
      );
      const resized = frames.filter((frame) => frame.resizes);
      assert.equal(
        resized.length,
        0,
        `${theme}: the wait's place changes its size in ${resized.length} frames, from ${resized[0]?.at} ms`,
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
      const last = shown.at(-1)?.end;
      assert.ok(last !== undefined, `${theme}: the conversation never showed`);
      const rest = belongs(theme, last.place, last.off);
      const off = shown.filter((frame) => Math.abs(frame.end.place - rest) > 1);
      assert.equal(
        off.length,
        0,
        `${theme}: the newest row shows away from its place in ${off.length} frames, by ${Math.round((off[0]?.end.place ?? rest) - rest)} px at ${off[0]?.at} ms`,
      );
      assert.equal(
        await page.evaluate(() => globalThis.__mainArea.asked()),
        0,
        `${theme}: opening asked for an earlier page that nobody had scrolled to`,
      );
    },
  ]),
];
