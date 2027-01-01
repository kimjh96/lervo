// The reading checks in the main area harness: a reader wheels up from the live end through a
// history whose earlier pages land late, without a pause, to its first row. A row in view only comes
// down, by what was wheeled. The list of `aa642a150` measured a landed page's rows one by one as the
// reader came to them; each was shorter than its estimate, WebKit takes no correction while the wheel
// runs, and their sum was written at the top, so the rows went back up (pli_68ce27a5).
/* global document, Element, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import {
  BACK_TOLERANCE,
  FOLLOWED_MS,
  followRows,
  LATE_MS,
  landed,
  measured,
  PAGE_ROWS_FEWEST,
  readsPastArrival,
  ROWS,
  SHOWN_FIRST,
  STALLED_FRAMES,
  standsAtStart,
  wheelsUntil,
} from "./history-reader.mjs";

/** The app's own font, and one whose lines break elsewhere, so no estimate fits both. */
const FONTS = { "the app's font": null, Verdana: "Verdana" };
/**
 * The history's pages, and how many of them the list opens with. The reader wheels once the list
 * rests, so the opening's rows are measured, or so many ms after the window came (`wheelsAfter`),
 * while most of them still wait for that (`page-landing.ts`).
 */
const READINGS = {
  "through pages that land late": { pages: 3, loaded: 1 },
  // A row shorter than the room above the first one, where a reader at the top waits for the page.
  "through late pages that end with a short reply": { pages: 3, loaded: 1, closing: "Done." },
  "through a full window": { pages: 6, loaded: 6 },
  // The estimates of rows not yet measured were corrected in one write at the top (pli_32ab2aa4).
  "through a full window that has just opened": { pages: 6, loaded: 6, wheelsAfter: 100 },
  // Other agents' items land between rows already measured, which then name their speaker.
  "through a full window that other agents joined": { pages: 6, loaded: 6, joining: 2 },
};
/**
 * The most rows one commit mounts for a reader: a whole view of the harness's rows, about 6, the 8
 * past each of its edges (`OVERSCAN_ROWS`), and the 4 a frame measures (`ROWS_A_FRAME`).
 */
const MOUNTED_MOST = 26;
/** For how many frames the gentle scroll goes on once a page has arrived. */
const GENTLE_FRAMES = 30;
/** Pages the window lets go of at least half of once the view goes to the live end. */
const FAR_PAGES = 14;
const FAR_WHEEL_PX = 1200;
/**
 * A reader who scrolls farther in a frame than a view, through pages that land soon after the list
 * asks: the history's pages, how long each takes, and how many the list opens with.
 */
const FAST_READING = [6, 60, 1.5, "Done."];
const FAST_PX = 2400;
/**
 * A reader who scrolls on at a hard flick's pace, through pages there as soon as the list asks: the
 * history's pages, and how many the list opens with. The list asks from far enough that every row of
 * a page is measured before the reader meets it, so it lands once. Counted in frames on both sides,
 * so a slow machine measures as many rows on the way as a fast one.
 */
const STEADY_READING = [6, 0, 1.5];
const STEADY_PX = 120;
const LANDINGS_A_PAGE = 1;
/** The most of the view's top that shows no row there, in px: the room over the first row, 86. */
const ROOM_MOST = 100;
/** The pages of the full window the end is reached from by key, and the agents that join it. */
const KEY_PAGES = 6;
const KEY_JOINING = 2;
/** How long the view is given to go to the end by a key, in ms. */
const JUMP_MS = 1000;
/** When the message is sent, by which the page names it. */
const SENT_AT = 1;

/** Counts the most rows that one commit mounts from now on. */
const countMounted = (page) =>
  page.evaluate(() => {
    globalThis.__mountedMost = 0;
    new MutationObserver((changes) => {
      const added = changes
        .flatMap(({ addedNodes }) => [...addedNodes])
        .filter((node) => node instanceof Element && node.matches("[data-index]")).length;
      globalThis.__mountedMost = Math.max(globalThis.__mountedMost, added);
    }).observe(document.querySelector('[role="log"]'), { childList: true, subtree: true });
  });

/**
 * A page that arrives while the wheel runs lands once it rests (`page-landing.ts`). It landed at
 * once, and the frame that measured its rows took 46 to 53 ms of a scroll (pli_3376eb5c). The list's
 * length does not tell it: the virtualizer writes that at rest whenever the page lands. The reader
 * is still near the top meanwhile, and the list asks for no further page until this one has landed.
 */
const landsAtRest = (settle) => [
  "a page that arrives while the wheel runs lands once the wheel rests, and moves no row",
  async (page) => {
    await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
    await settle(page);
    await page.locator('[role="log"]').hover();
    await page.evaluate((history) => globalThis.__mainArea.readBack(...history), [3, LATE_MS, 1]);
    await settle(page);
    await measured(page);
    await followRows(page);
    const { index, views, longest } = await readsPastArrival(page, GENTLE_FRAMES);
    const { asked } = await page.evaluate(() => globalThis.__mainArea.pagesRead());
    assert.equal(asked, 1, `the list asked for ${asked} pages while the first one waited`);
    assert.ok(views > 1, `the reader came within a view of the top (${views} views)`);
    assert.ok(
      index < PAGE_ROWS_FEWEST,
      `the page landed while the wheel ran (row ${index}; the longest wait between two scrolls was ${longest} ms)`,
    );
    await landed(page);
    await page.waitForTimeout(FOLLOWED_MS);
    const { back } = await page.evaluate(() => globalThis.__readSeen);
    assert.ok(Math.max(0, ...back) <= BACK_TOLERANCE, `rows went back up ${back.join(", ")} px`);
  },
];

/** Scrolls up by `px` in every frame, and follows the view at the top until the first page is there or none comes. */
const readOn = (page, px) =>
  page.evaluate(
    ([rows, px, room, stalled]) =>
      new Promise((resolve) => {
        const view = document.querySelector('[role="log"]');
        const seen = { whole: false, frames: 0, empty: [], landings: 0 };
        let shown = false;
        let length = 0;
        let place = view.scrollTop;
        let still = 0;
        const frame = () => {
          const top = view.getBoundingClientRect().top;
          const first = Math.min(
            view.clientHeight,
            ...[...document.querySelectorAll(rows)].map(
              (row) => row.getBoundingClientRect().top - top,
            ),
          );
          // The frame that takes the reader there can show no row: none is mounted so far away.
          if (first <= room) shown = true;
          else if (shown && view.scrollTop === 0) seen.empty.push(Math.round(first));
          seen.frames += 1;
          still = view.scrollHeight === length && view.scrollTop === place ? still + 1 : 0;
          place = view.scrollTop;
          if (length > 0 && view.scrollHeight > length) seen.landings += 1;
          length = view.scrollHeight;
          seen.whole = globalThis.__mainArea.readWhole() && view.scrollTop === 0;
          if (seen.whole || still > stalled) return resolve(seen);
          view.scrollBy(0, -px);
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    [ROWS, px, ROOM_MOST, STALLED_FRAMES],
  );

/**
 * A page can land in parts near the top, and the last can be shorter than such a frame's scroll. The
 * list then stood at the place it had written while the view stood at the top, asked for no page,
 * and heard of no scroll again: 13 of 40 real wheels stopped there (pli_e6211574).
 */
const readsToStart = (settle) => [
  "a reader who scrolls past each part of a page as it lands comes to the start, with rows at the top",
  async (page) => {
    await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
    await settle(page);
    await page.evaluate((history) => globalThis.__mainArea.readBack(...history), FAST_READING);
    await settle(page);
    await measured(page);
    const { whole, frames, empty } = await readOn(page, FAST_PX);
    const { asked, come } = await page.evaluate(() => globalThis.__mainArea.pagesRead());
    assert.ok(whole, `the reader stopped at the top after ${come} of ${asked} pages asked for`);
    assert.equal(
      empty.length,
      0,
      `${empty.length} of ${frames} frames showed no row in the top ${empty.join(", ")} px`,
    );
  },
];

/**
 * Each landing lays the view out anew, which takes the app's window two frames, and holds a reader who
 * scrolls on at the top until it is there. Landed eight rows at a time, 5 pages did so 243 times here,
 * and 10 times landed whole (pli_10ab89d2): twice a page, since the list asked from 3 views away and
 * the reader met each page half measured (pli_00f45035).
 */
const landsWhole = (settle) => [
  "a page lands once for a reader who scrolls on at the top",
  async (page) => {
    await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
    await settle(page);
    await page.evaluate((history) => globalThis.__mainArea.readBack(...history), STEADY_READING);
    await settle(page);
    await measured(page);
    const { whole, landings } = await readOn(page, STEADY_PX);
    const { come } = await page.evaluate(() => globalThis.__mainArea.pagesRead());
    assert.ok(whole, `the reader stopped at the top after ${come} pages`);
    assert.ok(
      landings <= come * LANDINGS_A_PAGE,
      `${come} pages landed in ${landings} parts, not ${LANDINGS_A_PAGE} each`,
    );
  },
];

/**
 * Sends a message and answers the view as each frame paints it until the message has come and the
 * page rests: its rows, and its distance from the end. A message opens its room as it comes, and a
 * frame that is late reads the view before it has followed that. Read one second after the send, a
 * slow runner was still on the way there and read 4 px (run 53130248576).
 */
const sentAndFollowed = async (page, settle) => {
  await page.evaluate(
    ([rows, at]) => {
      const view = document.querySelector('[role="log"]');
      const frames = [];
      let follows = true;
      const frame = () => {
        const { top, bottom } = view.getBoundingClientRect();
        const inView = [...document.querySelectorAll(rows)].filter((row) => {
          const box = row.getBoundingClientRect();
          return box.height > 0 && box.bottom > top && box.top < bottom;
        });
        const fromEnd = view.scrollHeight - view.clientHeight - view.scrollTop;
        frames.push({ rows: inView.length, fromEnd });
        if (follows) requestAnimationFrame(frame);
      };
      globalThis.__stopFollowing = () => {
        follows = false;
        frame();
        return frames;
      };
      requestAnimationFrame(frame);
      globalThis.__mainArea.send(at);
    },
    [ROWS, SENT_AT],
  );
  await page.waitForFunction((at) => globalThis.__mainArea.came(at), SENT_AT);
  await settle(page);
  return page.evaluate(() => globalThis.__stopFollowing());
};

/**
 * A message sent from the first row of a long history goes to the live end, and the window lets go
 * of the pages before it. The list stood then at less than half the distance written, took that for
 * the place from before the write, and went back to the top with no row in view on the way.
 */
const goesFar = (settle) => [
  "a message sent from the top of a long history shows at the live end, with rows in every frame",
  async (page) => {
    await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
    await settle(page);
    await page.evaluate((history) => globalThis.__mainArea.readBack(...history), [FAR_PAGES, 0, 1]);
    await page.locator('[role="log"]').hover();
    const { reached, wheels } = await wheelsUntil(page, () => standsAtStart(page), FAR_WHEEL_PX);
    assert.ok(reached, `the reader stopped before the start of the history after ${wheels} wheels`);
    await settle(page);
    const frames = await sentAndFollowed(page, settle);
    const empty = frames.filter(({ rows }) => rows === 0).length;
    assert.equal(empty, 0, `${empty} of ${frames.length} frames showed no row`);
    const { fromEnd } = frames.at(-1);
    assert.ok(fromEnd <= BACK_TOLERANCE, `the view rests ${fromEnd} px above the live end`);
  },
];

/**
 * The keys that go to the end of what scrolls. The command modifier is the one the app takes, as the
 * page tells it: Playwright's WebKit names a Mac to the page on Linux too, where Playwright's own
 * `ControlOrMeta` presses Control.
 */
const END_KEYS = {
  End: () => "End",
  "The command modifier and Down": (modifier) =>
    `${modifier === "command" ? "Meta" : "Control"}+ArrowDown`,
};

/**
 * Agents join while the reader is far up, and the measured rows below then name their speaker. Left
 * to WebKit, the key's own scroll ended at the first of them the list corrected (pli_a3a0f8c9).
 */
const goesToEndByKey = (settle) =>
  Object.entries(END_KEYS).map(([name, keyFor]) => [
    `${name} pressed far up a full window that other agents joined goes to the live end`,
    async (page) => {
      await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
      await settle(page);
      await page.locator('[role="log"]').hover();
      await page.evaluate(
        (history) => globalThis.__mainArea.readBack(...history),
        [KEY_PAGES, 0, KEY_PAGES],
      );
      await settle(page);
      await measured(page);
      const { reached } = await wheelsUntil(page, () => standsAtStart(page), FAR_WHEEL_PX);
      assert.ok(reached, "the reader stopped before the start of the history");
      await page.evaluate((agents) => globalThis.__mainArea.joinPages(agents), KEY_JOINING);
      await settle(page);
      await measured(page);
      await page.locator('[role="log"]').focus();
      const modifier = await page.evaluate(() => globalThis.__mainArea.commandModifier);
      await page.keyboard.press(keyFor(modifier));
      await page.waitForTimeout(JUMP_MS);
      const fromEnd = await page.evaluate(() => {
        const view = document.querySelector('[role="log"]');
        return view.scrollHeight - view.clientHeight - view.scrollTop;
      });
      assert.ok(fromEnd <= BACK_TOLERANCE, `the view rests ${fromEnd} px above the live end`);
    },
  ]);

/** The reading checks, each reading in each font; `settle` waits for the page to rest. */
export function readingChecks(settle) {
  const readings = Object.entries(READINGS).flatMap(
    ([reading, { pages, loaded, closing, joining, wheelsAfter }]) =>
      Object.entries(FONTS).map(([name, family]) => [
        `rows never go back up while a reader wheels up ${reading}, in ${name}`,
        async (page) => {
          if (family !== null)
            await page.addStyleTag({ content: `* { font-family: ${family} !important; }` });
          await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
          await settle(page);
          await page.locator('[role="log"]').hover();
          await page.evaluate(
            (history) => globalThis.__mainArea.readBack(...history),
            [pages, LATE_MS, loaded, closing],
          );
          if (wheelsAfter === undefined) await settle(page);
          else await page.waitForTimeout(wheelsAfter);
          if (joining !== undefined) {
            await page.evaluate((agents) => globalThis.__mainArea.joinPages(agents), joining);
            await settle(page);
          }
          if (wheelsAfter === undefined) await measured(page);
          await followRows(page);
          await countMounted(page);
          const { reached, wheels } = await wheelsUntil(page, () => standsAtStart(page));
          await page.waitForTimeout(FOLLOWED_MS);
          assert.ok(reached, `the reader stopped before the start after ${wheels} wheels`);
          const { back, frames, lengths } = await page.evaluate(() => globalThis.__readSeen);
          const far = back.filter((px) => px > BACK_TOLERANCE);
          assert.equal(
            far.length,
            0,
            `rows went back up ${far.length} times in ${frames} frames: ${far.map((px) => px.toFixed(1)).join(", ")} px`,
          );
          // A page the reader met before its rows were measured had them all measured in the frame it
          // landed in, 65 and 103 ms long in the release shell (pli_efba0c62).
          const most = await page.evaluate(() => globalThis.__mountedMost);
          assert.ok(most <= MOUNTED_MOST, `one commit mounted ${most} rows`);
          // Each change is a correction the virtualizer writes once the wheel rests; in the app's
          // WebKit the write drops the first event of the next flick.
          if (loaded === pages && wheelsAfter === undefined)
            assert.equal(
              lengths.length,
              1,
              `rows already measured changed the list's length ${lengths.length - 1} times: ${lengths.join(", ")} px`,
            );
        },
      ]),
  );
  return [
    ...readings,
    landsAtRest(settle),
    readsToStart(settle),
    landsWhole(settle),
    goesFar(settle),
    ...goesToEndByKey(settle),
  ];
}
