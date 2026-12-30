// The fade clocks check (ADE motion, "Every motion starts on its first frame"; pli_09b363d8). WebKit
// starts an animation at the time the task that made it began, not at the frame that first shows
// it, so the time a long task takes after starting a fade was cut off its front: in the installed
// app a conversation opened after the window came back ran 53 ms and showed its fade at 0.17 on the
// first frame. The page binds every motion to its first frame, as the app's composition root does.
//
// This check builds `test/harness/fade-clocks`, opens it in a headless WebKit on the real clock, and
// plays each kind of motion shown, hidden, and shown again, each change inside a task that runs on
// after it: once for `SHORT_TASK_MS`, and once for longer than the page's longest motion, which
// ended every motion before its first frame (pli_7dcd3003). Every motion the change starts must
// read at most one frame on the first frame that shows it, and must run on the next. A change that
// should show something and starts no motion fails too, so a scene that stops moving never passes
// unread, and showing a scene again must start the same motions its first showing did: a place
// whose content left and came back skipped its space move on every showing after the first, so the
// project list's space jumped open (pli_e6e01cfe).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-fade-clocks.mjs
/* global document, requestAnimationFrame -- handed to the page */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";

/** A task that makes a change and runs on after it, as a reopening after the window returns did. */
const SHORT_TASK_MS = 60;
/** One display frame, the most a motion may have run when its first frame shows. */
const FRAME_MS = 1000 / 60;
/** The task lengths each scene plays at: the short one, and one longer than every motion it starts. */
const tasksOf = (longestMs) => [SHORT_TASK_MS, longestMs + FRAME_MS];
/** How long each state stays before the next change: past every dwell, leaving, and arrival. */
const STAY_MS = 1500;
/** Each scene's changes after it mounts hidden: shown, hidden, and shown again. */
const CHANGES = [true, false, true];

/**
 * Makes one change in a task that runs `taskMs` and reads each motion it started on the next frame,
 * the first that shows it, and again on the frame after.
 */
const change = (page, name, shown, taskMs) =>
  page.evaluate(
    async ([name, shown, taskMs]) => {
      const before = new Set(document.getAnimations());
      globalThis.__fades.show(name, shown);
      const start = performance.now();
      while (performance.now() - start < taskMs);
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      await frame();
      const started = document.getAnimations().filter((animation) => !before.has(animation));
      const first = started.map((animation) => animation.currentTime);
      await frame();
      return started.map((animation, index) => ({
        motion: animation.animationName ?? animation.transitionProperty ?? "script",
        ms: first[index],
        next: animation.currentTime,
        state: animation.playState,
      }));
    },
    [name, shown, taskMs],
  );

const directory = mkdtempSync(join(tmpdir(), "lervo-fade-clocks-"));
const failures = [];
let read = 0;
try {
  await buildPage("fade-clocks", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    const page = await browser.newPage();
    await openServed(page, site);
    const { scenes, longestMs } = await page.evaluate(() => globalThis.__fades);
    for (const taskMs of tasksOf(longestMs))
      for (const name of scenes) {
        /** The motions the scene's first showing started, which every later showing must start too. */
        let first = null;
        await page.evaluate((name) => globalThis.__fades.show(name, false), name);
        await page.waitForTimeout(STAY_MS);
        for (const [index, shown] of CHANGES.entries()) {
          const motions = await change(page, name, shown, taskMs);
          const at = `${name}, ${Math.round(taskMs)} ms task, change ${index + 1} (${shown ? "shown" : "hidden"})`;
          if (shown && motions.length === 0) failures.push(`${at}: started no motion`);
          if (shown) {
            const started = motions
              .map(({ motion }) => motion)
              .sort()
              .join(", ");
            first ??= started;
            if (started !== first)
              failures.push(`${at}: started ${started || "nothing"}, not ${first} as it first did`);
          }
          for (const { motion, ms, next, state } of motions) {
            read += 1;
            const time = typeof ms === "number" ? `${ms.toFixed(1)} ms` : String(ms);
            console.log(`${at}: ${motion} at ${time} on its first frame, ${state} after`);
            if (typeof ms !== "number" || ms > FRAME_MS)
              failures.push(
                `${at}: ${motion} at ${time} on its first frame, over ${FRAME_MS.toFixed(1)} ms`,
              );
            // A held motion must run from its first frame on, not stay where it was held.
            else if (state === "paused" || (state === "running" && !(next > ms)))
              failures.push(`${at}: ${motion} ${state} at ${String(next)} ms on its second frame`);
          }
          await page.waitForTimeout(STAY_MS);
        }
      }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`fade clocks: ${failures.length} failed of ${read} motions read`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`fade clocks: ${read} motions read, each within one frame on its first frame`);
