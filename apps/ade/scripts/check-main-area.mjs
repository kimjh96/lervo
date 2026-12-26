// The main area check (ADE convention, "Testing"). It builds the page of `harness/main-area`, opens
// it in a headless WebKit, and shows a conversation of thousands of messages in the window's real
// height chain, in light and dark, both as the first view and after a change of view. The header
// must stand at the window's top, the conversation must scroll inside the window, and the reply
// card must stand inside it and take typing, each reached by the pointer rather than by a layer
// over it. On 2026-12-05 ADE 0.22.1 failed all of these in a long conversation: the main area's view
// grew to the list's height, so the header and the reply card left the window and the list no
// longer scrolled. Short conversations fit the window, so no short fixture showed it.
//
// It also ends the conversation with tool lines and with a reply while an agent works, and the
// working line must stand where the agent's next item would, the room between a message and a run
// of tool lines (space.20), under each: on 2026-12-07 a reply's row kept its own room below it, so
// the line stood 15 px under tool lines but 30 px under a reply, and the dock's own space.12 then
// left 11.81 and 12.36 px, a room the conversation has nowhere else (pli_ddb19275).
//
// It opens a conversation whose first window lands before the wait for it is named, and after
// (`opening-checks.mjs`), and runs the live end's checks (`live-end-checks.mjs`), the growing text's
// checks (`grown-text-checks.mjs`), the list's layer checks (`list-layer-checks.mjs`), the reading
// checks (`reading-checks.mjs`), the check of which rows a scroll draws (`drawn-rows-checks.mjs`),
// the check that a view that left leaves memory too (`left-view-checks.mjs`), the check that a sent
// message keeps the rows before it (`sent-message-checks.mjs`), the checks that a room's failed
// reads say why (`failed-read-checks.mjs`), the check that a reply in a room waits for its own agent
// (`waiting-reply-checks.mjs`), and the checks of the record of the view's moves
// (`view-move-checks.mjs`).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-main-area.mjs
/* global document, getComputedStyle, innerHeight, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drawnRowsChecks } from "./drawn-rows-checks.mjs";
import { failedReadChecks } from "./failed-read-checks.mjs";
import { grownTextChecks } from "./grown-text-checks.mjs";
import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { latePlaceChecks } from "./late-place-checks.mjs";
import { leftViewChecks } from "./left-view-checks.mjs";
import { listLayerChecks } from "./list-layer-checks.mjs";
import { liveEndChecks } from "./live-end-checks.mjs";
import { openingChecks } from "./opening-checks.mjs";
import { MEASURING_LIMIT_MS, settle, watchTimers } from "./page-settle.mjs";
import { readingChecks } from "./reading-checks.mjs";
import { resizeChecks } from "./resize-checks.mjs";
import { returnedEndChecks } from "./returned-end-checks.mjs";
import { sentMessageChecks } from "./sent-message-checks.mjs";
import { viewMoveChecks } from "./view-move-checks.mjs";
import { waitingReplyChecks } from "./waiting-reply-checks.mjs";

const HEIGHT = 700;
/** A long conversation: far taller than the window, as the owner's was. */
const MESSAGES = 3000;
const HEADER = "header";
const LOG = '[role="log"]';
const FIELD = "textarea";
const RESIZE_LOOP = "ResizeObserver loop completed with undelivered notifications";

const show = async (page, view, theme, ending, limit) => {
  await page.evaluate(
    ([shown, mode, end]) => globalThis.__mainArea.show(shown, mode, end ?? undefined),
    [view, theme, ending ?? null],
  );
  await settle(page, { limit });
};

/** A conversation short enough to show its end at once, and long enough to reach the dock. */
const ENDED = 40;
/**
 * The endings the harness lays out (`Ending` in its page): a notice that is over ends two of them,
 * so the end must skip it as it skips a silent mark (Orin on #1394).
 */
const ENDINGS = ["tools", "reply", "ended", "waiting", "waited", "stopping", "stopped"];
/** Half a device pixel at 2x, the step the compositor places a layer on. */
const ROOM_TOLERANCE = 0.25;

/**
 * The room from the conversation's last row to the working line's top, and the room a message and
 * a run of tool lines keep between them (`--space-20`), in px. A row holds only the room above it,
 * so it ends where its content does.
 */
const roomAboveLine = (page) =>
  page.evaluate(() => {
    // The conversation ends at its last row that shows something; a mark after it draws nothing.
    const rows = [...document.querySelectorAll("[data-index]:not([data-silent])")];
    // The list lays its rows out in their order, the newest last.
    const last = rows.at(-1);
    const end = last.getBoundingClientRect().bottom;
    const room = parseFloat(getComputedStyle(last).getPropertyValue("--space-20"));
    // A scroll rests on a whole pixel, so a list of fractional height ends a part of one off.
    const view = last.closest('[role="log"]').getBoundingClientRect().bottom;
    const rest = view - document.querySelector("[data-list-end]").getBoundingClientRect().bottom;
    const line = document.querySelector("[data-working-line]").getBoundingClientRect().top;
    return { room, rest, above: line - end - rest };
  });

/**
 * Where the header, the conversation, and the reply card's field stand, whether the pointer reaches
 * each one's center, and how far what holds the conversation scrolls when it is pushed. A box that
 * only hides its overflow still scrolls, to a drag that selects past its edge or to a caret, so a
 * layer reaching past its bottom would let the whole main area move.
 */
const read = (page) =>
  page.evaluate(
    ([header, log, field]) => {
      const live = (selector) =>
        [...document.querySelectorAll(selector)].find(
          (element) => element.closest("[data-leaving]") === null,
        );
      const place = (selector) => {
        const element = live(selector);
        if (element === undefined) return null;
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          top: box.top,
          bottom: box.bottom,
          reached: hit !== null && (hit === element || element.contains(hit)),
          scrollTop: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        };
      };
      const pushed = (element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      };
      return {
        window: innerHeight,
        header: place(header),
        log: place(log),
        field: place(field),
        main: pushed(document.querySelector("main")),
        page: pushed(document.scrollingElement),
      };
    },
    [HEADER, LOG, FIELD],
  );

/** The header, the conversation, and the reply card stand in the window and answer the pointer. */
async function assertFits(page, scene) {
  const shown = await read(page);
  for (const part of ["header", "log", "field"]) {
    const box = shown[part];
    assert.ok(box !== null, `${scene}: no ${part} shows`);
    assert.ok(
      box.top >= -0.5 && box.bottom <= shown.window + 0.5,
      `${scene}: the ${part} stands at ${Math.round(box.top)} to ${Math.round(box.bottom)} px in a ${shown.window} px window`,
    );
    assert.ok(box.reached, `${scene}: a layer covers the ${part}`);
  }
  assert.ok(shown.header.top < 0.5, `${scene}: the header stands ${shown.header.top} px down`);
  assert.equal(shown.main, 0, `${scene}: the main area scrolled ${shown.main} px`);
  assert.equal(shown.page, 0, `${scene}: the page scrolled ${shown.page} px`);
  assert.ok(
    shown.log.scrollHeight > shown.log.clientHeight * 10,
    `${scene}: the conversation is ${shown.log.scrollHeight} px tall in a ${shown.log.clientHeight} px log`,
  );
}

/** The conversation scrolls under the wheel, and the reply card's field takes typing. */
async function assertWorks(page, scene) {
  const log = page.locator(LOG);
  const before = await log.evaluate((element) => element.scrollTop);
  const box = await log.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.wheel(0, -1200);
  await page
    .waitForFunction(
      ([selector, from]) => document.querySelector(selector).scrollTop < from,
      [LOG, before],
      { timeout: 2000 },
    )
    .catch(() => {});
  const after = await log.evaluate((element) => element.scrollTop);
  assert.ok(after < before, `${scene}: the wheel left the conversation at ${before} px`);
  const field = page.locator(FIELD);
  await field.click();
  await page.keyboard.type("Ship it");
  assert.equal(await field.inputValue(), "Ship it", `${scene}: the reply card took no typing`);
  // Focusing a reply card out of the window scrolls the main area, though it hides overflow, and
  // takes the header with it (2026-12-05).
  const typed = await read(page);
  assert.equal(typed.main, 0, `${scene}: typing scrolled the main area ${typed.main} px`);
  assert.ok(typed.header.top < 0.5, `${scene}: typing moved the header ${typed.header.top} px`);
}

/** The frames a placing is followed for: past the window's or the view's arrival and the list's. */
const PLACING_FRAMES = 40;

/**
 * Longer than the window's arrival (`motion.duration.enter`) and a view's, which crosses the old
 * one over `enter` and `leave` (twice the longest, for a margin): how long the first frame is late,
 * its fade not yet moved, before the conversation's items arrive (pli_31daa156, pli_ab3a5e38).
 */
const LATE_MS = 400;

/**
 * Shows `view` and follows each frame until the list is placed and whole: the list's own opacity,
 * the opacity of the view and the window that hold it, and its opacity as painted through them.
 *
 * Every fade that runs before the list is placed holds still until it is placed, then runs, the
 * window's or the view's and one that starts after the change. So the holder has not moved when
 * the list is placed, however fast or slow the machine renders it: the check reads why the holder
 * still arrives, never how quickly the list was measured, which let a slow CI machine place it
 * after a fade that had run (Bora and Orin on #1430; a view's change failed with 90 ms frames).
 *
 * With `late`, the window opens, or the view changes, to a conversation with no items yet, as on a
 * machine whose first frame comes late, and the items arrive after `LATE_MS` of the page's own
 * time, longer than any clock of the arrival.
 */
const followPlacing = (page, view, theme, { late = false } = {}) =>
  page.evaluate(
    ([shown, mode, count, lateMs]) =>
      new Promise((done) => {
        const frames = [];
        const opacity = (element) => Number(getComputedStyle(element).opacity);
        const held = new Set();
        // Every motion that runs before the list is placed holds still, including one that starts
        // after the change, such as a view's arrival that restarts as the old view leaves.
        const hold = () => {
          for (const animation of document.getAnimations())
            if (animation.playState === "running") {
              animation.pause();
              held.add(animation);
            }
        };
        const tick = () => {
          const list = document.querySelector("[data-placed]");
          let through = 1;
          for (let box = list?.parentElement ?? null; box !== null; box = box.parentElement)
            through *= opacity(box);
          const own = list === null ? 1 : opacity(list);
          // The old view's copy, which leaves on its own fade, never on a clock of its own.
          const leaving = document.querySelector("[data-leaving]") !== null;
          frames.push({
            placed: list !== null,
            own,
            held: through,
            painted: own * through,
            leaving,
          });
          if (list === null) hold();
          else {
            for (const animation of held) animation.play();
            held.clear();
          }
          if (frames.length >= count) done(frames);
          else requestAnimationFrame(tick);
        };
        globalThis.__mainArea.show(shown, mode, undefined, lateMs > 0);
        hold();
        if (lateMs === 0) {
          requestAnimationFrame(tick);
          return;
        }
        setTimeout(() => {
          globalThis.__mainArea.deliver(shown);
          requestAnimationFrame(tick);
        }, lateMs);
      }),
    [view, theme, PLACING_FRAMES, late ? LATE_MS : 0],
  );

/**
 * A conversation placed while what holds it still fades in, the window as it opens or a view as it
 * changes, shows at once and fades on that clock alone: it never fades again inside it, which
 * showed it at the square of the holder's opacity (ADE motion, "Coming and going"). Its holder
 * must still arrive when it is placed, or the check proves nothing.
 */
function assertPlacedOnItsHoldersClock(frames, scene) {
  const first = frames.findIndex((frame) => frame.placed);
  assert.ok(first !== -1, `${scene}: the conversation was never placed`);
  // The holder's opacity alone: a list that fades on its own reads low through its own opacity too.
  assert.ok(
    frames[first].held < 0.9,
    `${scene}: the conversation was placed with its holder at ${frames[first].held.toFixed(2)}, after it arrived`,
  );
  const faded = frames.find((frame) => frame.placed && frame.own < 0.999);
  assert.ok(
    faded === undefined,
    `${scene}: the conversation fades on its own clock to ${faded?.own.toFixed(2)} inside its holder`,
  );
}

const checks = Object.fromEntries([
  ...readingChecks(settle),
  ...drawnRowsChecks(settle),
  ...resizeChecks(settle),
  ...["light", "dark"].flatMap((theme) => [
    [
      `a conversation placed as the window opens fades with the window alone, however late, in ${theme}`,
      async (page) => {
        const frames = await followPlacing(page, ENDED, theme, { late: true });
        assertPlacedOnItsHoldersClock(frames, `window, ${theme}`);
      },
    ],
    [
      `a conversation placed as its view arrives fades with the view alone, however late, in ${theme}`,
      async (page) => {
        await show(page, "start", theme);
        const frames = await followPlacing(page, ENDED, theme, { late: true });
        assertPlacedOnItsHoldersClock(frames, `view, ${theme}`);
        // The old view leaves on its own fade, which the late frame held still too.
        assert.ok(
          frames[0].leaving,
          `view, ${theme}: the old view left on a clock while its fade was held still`,
        );
      },
    ],
    [
      `a long conversation fits the window as the first view, in ${theme}`,
      async (page) => {
        await show(page, MESSAGES, theme, undefined, MEASURING_LIMIT_MS);
        await assertFits(page, `first view, ${theme}`);
        await assertWorks(page, `first view, ${theme}`);
      },
    ],
    [
      `a long conversation fits the window after a change of view, in ${theme}`,
      async (page) => {
        await show(page, "start", theme);
        await show(page, MESSAGES, theme, undefined, MEASURING_LIMIT_MS);
        await assertFits(page, `after a change, ${theme}`);
        await assertWorks(page, `after a change, ${theme}`);
      },
    ],
    ...openingChecks(theme, ENDED),
    ...listLayerChecks(theme, MESSAGES),
    ...liveEndChecks(theme, ENDED, (page) => show(page, ENDED, theme)),
    ...latePlaceChecks(theme, (page) => show(page, ENDED, theme)),
    ...returnedEndChecks(theme, (page) => show(page, ENDED, theme)),
    ...grownTextChecks(theme, (page) => show(page, ENDED, theme)),
    ...sentMessageChecks(theme, (page) => show(page, ENDED, theme)),
    ...failedReadChecks(theme, (page) => show(page, ENDED, theme)),
    ...waitingReplyChecks(theme, (page) => show(page, ENDED, theme)),
    ...viewMoveChecks(theme, (page) => show(page, ENDED, theme)),
    ...leftViewChecks(theme, (page, messages) => show(page, messages, theme, "tools")),
    [
      `the working line stands where the next item would, under tool lines, a reply, a reply whose turn ended, and a notice that is over, in ${theme}`,
      async (page) => {
        // One page through every ending: the last items change as well as grow, and the end stays.
        for (const ending of ENDINGS) {
          await show(page, ENDED, theme, ending);
          const { room, rest, above } = await roomAboveLine(page);
          assert.ok(
            Math.abs(rest) < 1,
            `${theme}: the list ends ${rest.toFixed(2)} px off under ${ending}`,
          );
          assert.equal(room, 20, `${theme}: space.20 reads ${room} px`);
          assert.ok(
            Math.abs(above - room) <= ROOM_TOLERANCE,
            `${theme}: the line stands ${above.toFixed(2)} px under ${ending}, not ${room} px`,
          );
        }
      },
    ],
  ]),
]);

const directory = mkdtempSync(join(tmpdir(), "lervo-main-area-"));
let failed = 0;
try {
  await buildPage("main-area", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({ viewport: { width: 1200, height: HEIGHT } });
      const errors = [];
      // The virtualizer measures rows as they mount, and WebKit reports the measures it delivers
      // in the next frame as an error event; nothing failed.
      page.on("pageerror", (error) => {
        if (!String(error).includes(RESIZE_LOOP)) errors.push(String(error));
      });
      try {
        await watchTimers(page);
        await openServed(page, site);
        await page.waitForFunction(() => globalThis.__mainArea !== undefined);
        await check(page);
        assert.deepEqual(errors, []);
        process.stdout.write(`ok      ${name}\n`);
      } catch (error) {
        failed += 1;
        process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
        // A page error that unmounted the app fails the next query, not the error check: name it.
        for (const pageError of errors) process.stdout.write(`        page error: ${pageError}\n`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = failed === 0 ? 0 : 1;
