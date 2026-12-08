// The popovers check (ADE motion, "Overlays: command palette, menus, popovers"; pli_69a07685). It
// builds the page of `harness/popovers`, opens it in a headless WebKit, opens each floating surface
// from its opener, and reads every frame while something scrolls. A surface fixed in the window
// cannot follow its opener through a scroll in the frame the scroll paints, so it must close: in no
// frame may it stand whole where its opener was. A scroll elsewhere must leave it open and still.
// Closing gives the focus back to the opener without scrolling to it, so the view stays where the
// person scrolled it (pli_1ec71566).
// After 0.91.0 the list over the working line stayed open over the faded, inert line while the
// owner read earlier turns, and a sidebar menu stayed where its control had been.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-popovers.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";

/** How far, in px, a surface that stays may stand from where it opened: rounding only. */
const STILL_PX = 0.5;
/** Past the longest leave, so a surface that closed is gone. */
const LEAVE_MS = 700;

const OPENERS = {
  line: "[data-working-line] [aria-controls]",
  menu: "[data-menu-control] button",
  popover: "[data-popover-opener] button",
};

/** Wheels `by` px over the middle of the element `selector` names. */
const wheel = (selector, by) => async (page) => {
  const box = await page.locator(selector).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(100, box.height / 2));
  await page.mouse.wheel(0, by);
};

/**
 * Each case: the surface, what moves, and whether the surface must close. Reading earlier turns
 * makes the working line inert under its list; the sidebar's scroll moves the menu's control and
 * the popover's opener; each scroll leaves the other's surface where it is.
 */
const CASES = [
  {
    name: "the line's list as the view leaves the live end",
    surface: "line",
    act: wheel('[role="log"]', -600),
    closes: true,
  },
  {
    name: "the line's list as the sidebar scrolls",
    surface: "line",
    act: wheel("[data-sidebar]", 200),
    closes: false,
  },
  {
    name: "the menu as its control scrolls",
    surface: "menu",
    act: wheel("[data-sidebar]", 200),
    closes: true,
    byKey: true,
  },
  {
    name: "the menu as its control scrolls out of view",
    surface: "menu",
    act: wheel("[data-sidebar]", 600),
    closes: true,
    byKey: true,
  },
  {
    name: "the menu as the conversation scrolls",
    surface: "menu",
    act: wheel('[role="log"]', -600),
    closes: false,
  },
  {
    name: "the popover as its opener scrolls",
    surface: "popover",
    act: wheel("[data-sidebar]", 200),
    closes: true,
  },
  {
    name: "the popover as the conversation scrolls",
    surface: "popover",
    act: wheel('[role="log"]', -600),
    closes: false,
  },
];

/**
 * Shows a fresh window at the live end with the sidebar at its top, and opens `surface` by a click,
 * or by Return on its focused opener when `byKey`: WebKit never focuses a button a click presses, so
 * only a surface a key opened has a control to give the focus back to.
 */
async function open(page, surface, site, byKey) {
  await openServed(page, site);
  await page.waitForFunction(() => globalThis.__popovers !== undefined);
  await page.evaluate(() => globalThis.__popovers.show("light"));
  await page.waitForTimeout(800);
  const opener = page.locator(OPENERS[surface]);
  if (byKey === true) {
    await opener.focus();
    await page.keyboard.press("Enter");
  } else await opener.click();
  await page.waitForTimeout(400);
}

/** Plays a case and returns its frames, read from just before the scroll until the leave ends. */
async function play(page, site, { surface, act, byKey }) {
  await open(page, surface, site, byKey);
  await page.evaluate((name) => globalThis.__popovers.record(name), surface);
  await page.waitForTimeout(100);
  await act(page);
  await page.waitForTimeout(LEAVE_MS);
  return page.evaluate(() => globalThis.__popovers.stop());
}

/**
 * What the conversation did over `frames`: how far it stood above its live end,
 * whether it still followed it, and when a wheel reached it. A list over the working line closes
 * only once the view leaves the live end, so this tells a scroll that never came from one the view
 * did not count as the person's (pli_03a3a405).
 */
function logOf(frames) {
  const [first] = frames;
  const last = frames.at(-1);
  const since = (t) => `${t - first.t} ms`;
  const moved = frames.find((frame) => frame.below !== first.below);
  const scrolled =
    moved === undefined
      ? `stayed ${first.below} px above its live end`
      : `moved from ${first.below} px above its live end at ${since(moved.t)} to ${last.below} px`;
  const heard =
    last.wheeledAt === null
      ? "no wheel reached it"
      : `a wheel reached it at ${since(last.wheeledAt)}`;
  const follows = last.live ? "still followed the live end" : "left the live end";
  return `the conversation ${scrolled} and ${follows} by ${since(last.t)}; ${heard}`;
}

/** Why a case's frames fail, or null. */
function judge(frames, { closes, byKey }) {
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
  if (closes && frames.at(-1).shows) return `the surface never closed; ${logOf(frames)}`;
  // The sidebar only ever moves the way the wheel moved it: closing never scrolls it back.
  let furthest = first.scrolled;
  for (const frame of frames) {
    if (frame.scrolled < furthest - STILL_PX)
      return `at ${frame.t} ms the sidebar scrolled back ${furthest - frame.scrolled} px`;
    furthest = Math.max(furthest, frame.scrolled);
  }
  if (byKey === true && !frames.at(-1).focused) return "closing gave the focus back to nothing";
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
    for (const each of CASES) {
      const failure = judge(await play(page, server, each), each);
      if (failure !== null) failures.push(`${each.name}: ${failure}`);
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
