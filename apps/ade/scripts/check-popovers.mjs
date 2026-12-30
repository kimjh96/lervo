// The popovers check (ADE motion, "Overlays: command palette, menus, popovers"; pli_69a07685). It
// builds the page of `test/harness/popovers`, opens it in a headless WebKit, opens each floating surface
// from its opener, and reads every frame while something scrolls. A surface fixed in the window
// cannot follow its opener through a scroll in the frame the scroll paints, so it must close: in no
// frame may it stand whole where its opener was. A scroll elsewhere must leave it open and still.
// Closing gives the focus back to the opener without scrolling to it, so the view stays where the
// person scrolled it (pli_1ec71566), and so does Escape with the focus inside the line's long list
// (pli_cf61d9d9). Whether a surface closed is read at the stop by a timer, not
// from the frames: Linux WebKit can stop rendering as a surface starts to leave, so neither a frame
// nor the leave's end comes, while timers still run (pli_03a3a405). A page that kept rendering must
// also have taken the surface away.
// After 0.91.0 the list over the working line stayed open over the faded, inert line while the
// owner read earlier turns, and a sidebar menu stayed where its control had been.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-popovers.mjs
/* global document -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assertGlass } from "./glass-on-page.mjs";
import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { watchTimers } from "./page-settle.mjs";

/** How far, in px, a surface that stays may stand from where it opened: rounding only. */
const STILL_PX = 0.5;
/** Past the longest leave, so a surface that closed is gone. */
const LEAVE_MS = 700;
/** How long, in ms, before the stop the last frame may come for the page to count as rendering. */
const PAINTING_MS = 120;

const OPENERS = {
  line: "[data-working-line] [aria-controls]",
  menu: "[data-menu-control] button",
  popover: "[data-popover-opener] button",
};

/** What a case's wheel scrolls. */
const SCROLLERS = {
  conversation: '[role="log"]',
  sidebar: "[data-sidebar]",
};

/** Wheels `by` px over the middle of the scroller `scrolls` names. */
async function wheel(page, scrolls, by) {
  const box = await page.locator(SCROLLERS[scrolls]).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(100, box.height / 2));
  await page.mouse.wheel(0, by);
}

/**
 * Each case: the surface, what its wheel scrolls and by how much, and whether the surface must
 * close. Reading earlier turns makes the working line inert under its list; the sidebar's scroll
 * moves the menu's control and the popover's opener; each scroll leaves the other's surface where
 * it is. Every wheel must move what it scrolls: a surface that stayed under a scroll that never
 * happened proves nothing, and the conversation's own follow once held a wheel from its live end
 * at 0 (2026-12-15).
 */
const CASES = [
  {
    name: "the line's list as the view leaves the live end",
    surface: "line",
    scrolls: "conversation",
    by: -600,
    closes: true,
  },
  {
    name: "the line's list as the sidebar scrolls",
    surface: "line",
    scrolls: "sidebar",
    by: 200,
    closes: false,
  },
  {
    name: "the menu as its control scrolls",
    surface: "menu",
    scrolls: "sidebar",
    by: 200,
    closes: true,
    byKey: true,
  },
  {
    name: "the menu as its control scrolls out of view",
    surface: "menu",
    scrolls: "sidebar",
    by: 600,
    closes: true,
    byKey: true,
  },
  {
    name: "the menu as the conversation scrolls",
    surface: "menu",
    scrolls: "conversation",
    by: -600,
    closes: false,
  },
  {
    name: "the popover as its opener scrolls",
    surface: "popover",
    scrolls: "sidebar",
    by: 200,
    closes: true,
  },
  {
    name: "the popover as the conversation scrolls",
    surface: "popover",
    scrolls: "conversation",
    by: -600,
    closes: false,
  },
];

/**
 * Shows a fresh window in `theme` at the live end with the sidebar at its top, and opens `surface` by a click,
 * or by Return on its focused opener when `byKey`: WebKit never focuses a button a click presses, so
 * only a surface a key opened has a control to give the focus back to.
 */
async function open(page, surface, site, { byKey, theme = "light" }) {
  await openServed(page, site);
  await page.waitForFunction(() => globalThis.__popovers !== undefined);
  await page.evaluate((shown) => globalThis.__popovers.show(shown), theme);
  await page.waitForTimeout(800);
  const opener = page.locator(OPENERS[surface]);
  if (byKey === true) {
    await opener.focus();
    await page.keyboard.press("Enter");
  } else await opener.click();
  await page.waitForTimeout(400);
}

/** Asserts what each surface's glass is as it rests open, in each theme. */
async function checkGlass(page, site) {
  for (const theme of ["light", "dark"])
    for (const surface of Object.keys(OPENERS)) {
      await open(page, surface, site, { theme });
      await assertGlass(page, `${surface} open, ${theme}`, ["menu"]);
    }
}

/** A window so short that the line's list has more to show than fits, so the keys can enter it. */
const SHORT = { width: 1000, height: 160 };

/**
 * Asserts that Escape with the focus in the line's long list closes it and gives the focus back to
 * the line's button, not to the page (pli_cf61d9d9). The keys go the whole way a person takes:
 * Return opens the list, Tab enters it, and Escape leaves it.
 */
async function checkEscape(page, site) {
  const size = page.viewportSize();
  await page.setViewportSize(SHORT);
  await open(page, "line", site, { byKey: true });
  const inList = () =>
    page.evaluate((opener) => {
      const id = document.querySelector(opener).getAttribute("aria-controls");
      return document.getElementById(id)?.contains(document.activeElement) === true;
    }, OPENERS.line);
  await page.keyboard.press("Tab");
  assert.ok(await inList(), "Tab never entered the line's long list, so Escape proves nothing");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(LEAVE_MS);
  const end = await page.evaluate(() => globalThis.__popovers.read("line"));
  assert.ok(!end.shows || end.leaving, "Escape left the line's list open");
  assert.ok(end.focused, "Escape in the line's list gave the focus back to nothing");
  await page.setViewportSize(size);
}

/** Plays a case and returns its record, read from just before the scroll until the leave ends. */
async function play(page, site, { surface, scrolls, by, byKey, closes }) {
  await open(page, surface, site, { byKey });
  await page.evaluate((name) => globalThis.__popovers.record(name), surface);
  await page.waitForTimeout(100);
  await wheel(page, scrolls, by);
  // A timer asks whether the surface left, since frames may stop as it starts to.
  if (closes)
    await page
      .waitForFunction(
        (name) => {
          const now = globalThis.__popovers.read(name);
          return !now.shows || now.leaving;
        },
        surface,
        { polling: 25, timeout: LEAVE_MS },
      )
      .catch((error) => {
        if (error.name !== "TimeoutError") throw error;
      });
  await page.waitForTimeout(LEAVE_MS);
  return page.evaluate(() => globalThis.__popovers.stop());
}

/**
 * What happened over a case's `record`, in ms from its start: the frames painted and the longest
 * wait between two, what the sidebar and the conversation did, which wheels reached the page and
 * where, how far the document's animation clock moved while a timer ran, and how the surface
 * stood at the stop. A surface that never closed in its frames says by this whether nothing moved
 * its opener, no wheel landed where the case aimed, or the page stopped rendering after the close
 * (pli_03a3a405).
 */
function logOf({ frames, startedAt, stoppedAt, wheels, ticks, end }) {
  const [first] = frames;
  const last = frames.at(-1);
  const at = (t) => `${t - startedAt}`;
  const gap = frames.reduce(
    (most, frame, index) => (index === 0 ? most : Math.max(most, frame.t - frames[index - 1].t)),
    0,
  );
  const painted = `${frames.length} frames from ${at(first.t)} to ${at(last.t)} of ${at(stoppedAt)} ms, ${gap} ms apart at most`;
  const sidebar = `the sidebar scrolled ${first.scrolled} to ${last.scrolled} px`;
  const follows = last.live ? "following its live end" : "away from its live end";
  const conversation = `the conversation stood ${first.below} to ${last.below} px above its live end, ${follows}`;
  const heard =
    wheels.length === 0
      ? "no wheel reached the page"
      : wheels.map((wheel) => `a wheel on ${wheel.on} at ${at(wheel.t)}`).join(", ");
  const clock =
    ticks.length === 0
      ? "no timer ran"
      : `a timer ran ${ticks.length} times to ${at(ticks.at(-1).t)} ms while the animation clock moved to ${at(Math.max(...ticks.map((tick) => tick.timeline)))} ms`;
  const stood =
    end === null || !end.shows
      ? "gone"
      : `${end.leaving ? "leaving" : "open"}, its opener ${end.inert ? "inert" : "live"}, the sidebar at ${end.scrolled} px`;
  return `${painted}; ${sidebar}; ${conversation}; ${heard}; ${clock}; at the stop the surface stood ${stood}`;
}

/** Whether the page stopped rendering before the stop, so the last frames do not show the end. */
const stoppedRendering = ({ frames, stoppedAt }) => stoppedAt - frames.at(-1).t > PAINTING_MS;

/** How far, in px, the scroller a case wheels moved from the first frame to the stop. */
const SCROLLED = {
  conversation: (first, end) => end.below - first.below,
  sidebar: (first, end) => end.scrolled - first.scrolled,
};

/** Why a case's record fails, or null. */
function judge(record, { scrolls, closes, byKey }) {
  const { frames, end } = record;
  const [first] = frames;
  if (first === undefined || !first.shows || first.leaving) return "the surface did not show open";
  const moved = (frame) =>
    Math.abs(frame.dx - first.dx) > STILL_PX || Math.abs(frame.dy - first.dy) > STILL_PX;
  for (const frame of frames) {
    if (!frame.shows || frame.leaving) {
      if (!closes) return `at ${frame.t} ms the surface closed though its opener stayed`;
      continue;
    }
    if (frame.inert) return `at ${frame.t} ms the surface stands open over an inert opener`;
    if (moved(frame))
      return `at ${frame.t} ms the surface stands open ${frame.dy - first.dy} px from its opener`;
  }
  if (end === null) return "the record had no reading at its stop";
  if (Math.abs(SCROLLED[scrolls](first, end)) <= STILL_PX)
    return `the wheel never moved the ${scrolls}; ${logOf(record)}`;
  const closed = !end.shows || end.leaving;
  if (!closes && closed)
    return `by the stop the surface closed though its opener stayed; ${logOf(record)}`;
  if (closes && !closed) return `the surface never closed; ${logOf(record)}`;
  if (closes && end.shows && !stoppedRendering(record))
    return `the surface left but was never taken away; ${logOf(record)}`;
  // The sidebar only ever moves the way the wheel moved it: closing never scrolls it back.
  let furthest = first.scrolled;
  for (const frame of frames) {
    if (frame.scrolled < furthest - STILL_PX)
      return `at ${frame.t} ms the sidebar scrolled back ${furthest - frame.scrolled} px`;
    furthest = Math.max(furthest, frame.scrolled);
  }
  if (byKey === true && !end.focused) return "closing gave the focus back to nothing";
  return null;
}

async function main() {
  const directory = mkdtempSync(join(tmpdir(), "lervo-popovers-"));
  const server = await buildPage("popovers", directory).then(() => serve(directory));
  const browser = await (await webkit()).launch();
  const failures = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await watchTimers(page);
    await checkGlass(page, server);
    await checkEscape(page, server);
    for (const each of CASES) {
      const record = await play(page, server, each);
      const failure = judge(record, each);
      if (failure !== null) failures.push(`${each.name}: ${failure}`);
      else if (each.closes && record.end.shows && stoppedRendering(record))
        console.log(
          `note    ${each.name}: the page stopped rendering as the surface left; ${logOf(record)}`,
        );
    }
    assert.deepEqual(errors, [], "the page threw");
  } finally {
    await browser.close();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
  assert.deepEqual(failures, [], `popovers:\n${failures.join("\n")}`);
  console.log(`popovers: ok (${CASES.length} cases)`);
}

await main();
