// The status line check (Lervo ADE rooms, "The working line"; ADE motion, "Working status"). It
// builds the page of `test/harness/status-line`, opens it in a headless WebKit with a fake clock, and
// plays every scene of the mockup the owner confirmed on 2026-12-06 on the real `StatusLine`, in
// light and in dark: its everyday changes, the rapid changes it holds the line to, and three
// stretches of real agent work replayed with their own timing. It reads every 16 ms frame and fails
// on any frame the judge finds wrong: the line empty between two states that say something, a text
// that blinks, two contents of one place at once, a separator alone, words that move at once
// instead of easing, words that still move after the time a scene says its places settle by, or a
// state dot that pops: gone, moved, or cut to another opacity or color in one frame
// (`status-line-judge.mjs`). It fails, too, on a frame in which the sentence or one clause stands
// empty between its old words and its new, which cross in one place, even while the place stays
// open, and on words a scene's record turned away from above half that still show whole. It plays
// every scene once more in light with the end of every move heard three frames late, as a loaded CI
// host hears it, so the order of a move's end and the next record never rests on the host's speed.
// It fails too while working words show with a sweep that no longer runs, as a sweep that a clause
// change cancelled, and while a fade or move a change started has ended and still holds the line at
// the end of a scene, and while one scene's frames differ on a slow host, where real time passes
// between them and the page's own work comes late.
//
// Last, it reads pictures of the line, since what a style says is not always what is drawn: words
// that cross never thin out together, and no ellipsis stands over a letter in any room
// (`status-line-painted.mjs`).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-status-line.mjs [--scene <name>] [--shots <directory>]
//
// `--scene` plays one scene. `--shots` also saves a picture of the line at every frame, as
// `<scene>/<pass>-<ms>.png`, for a designer to read the frames by eye. Headless WebKit draws no
// blur, so the check reads what the line says and where, not its glass.
/* global document -- handed to the page */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { holdPageWork } from "./late-page-work.mjs";
import { paintedFindings } from "./status-line-painted.mjs";
import { findingsOf, hollows, judge, wholeAt } from "./status-line-judge.mjs";

const FRAME_MS = 16;
/** How long the cleared line and then a scene's first records settle, in virtual milliseconds. */
const CLEAR_MS = 1200;
const SETTLE_MS = 2000;
const SETTLE_STEP_MS = 4 * FRAME_MS;
/**
 * Each pass: a color scheme, and how many frames late the line hears that a move ended. Timing does
 * not depend on the scheme, so one late pass covers both. Three frames put a move's end after the
 * next record in `replay-solo`, where CI's WebKit once heard it (main f7d24e1ab, run 47683844233).
 */
const PASSES = [
  { scheme: "light", late: 0 },
  { scheme: "dark", late: 0 },
  { scheme: "light", late: 3 },
];
/**
 * Scenes each pass plays once more as on a loaded runner, with real time passing between its frames
 * and with what the timers queued coming only once the next frame's call has begun. It must read
 * the very frames it read without either: the line's clock is the fake one. Before the clock owned
 * the time of every motion that runs, a crossing that turns mid-way read 16 of its 102 frames up to
 * 0.25 apart, and CI failed it on one run in three. `tones` changes the dot's state four times:
 * before the dot's change waited for its start event, one frame read it back at its start, and CI
 * failed it as `pop at dimmed@32` (pli_1e92b09a). Before the clock waited for what the timers
 * queued, its breath stood a frame along on some runs (pli_faf07358). After a frame that changes the
 * dot's state the host waits longer than the change lasts: a change let go between two frames was
 * over by the next, and a Mac under load failed it as `pop at dimmed@1024` (pli_8d01c294).
 */
const STEADY = {
  scenes: new Set(["needs-mid-crossing", "tones"]),
  pauseMs: 40,
  changeMs: 400,
  within: 0.001,
};

/**
 * The first place where `a` and `b` differ by more than STEADY.within, as `path a against b`, or
 * undefined. The clock holds a motion at a rate of a millionth, not 0, so the time a frame takes to
 * read moves it by about a millionth of its opacity (0.146190 against 0.146191); a frame real time
 * moved differed by 0.254.
 */
function steadyApart(a, b, path) {
  if (typeof a === "number" && typeof b === "number")
    return Math.abs(a - b) <= STEADY.within ? undefined : `${path} ${a} against ${b}`;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object")
    return a === b ? undefined : `${path} ${JSON.stringify(a)} against ${JSON.stringify(b)}`;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const apart = steadyApart(a[key], b[key], `${path}.${key}`);
    if (apart !== undefined) return apart;
  }
  return undefined;
}

const { values: options } = parseArgs({
  options: { scene: { type: "string" }, shots: { type: "string" } },
  strict: true,
  allowPositionals: false,
});
if (options.shots?.startsWith("-") === true)
  throw new Error(`--shots needs a directory, not ${options.shots}`);
const shots = options.shots === undefined ? null : resolve(options.shots);

/**
 * Plays one scene on a page and returns its frames, each at its time from the first change, from
 * the frame before it. The cleared line and the scene's first records settle in steps of four
 * frames, since nothing reads them; each watched frame then costs one move of the fake clock and
 * one call to the page. A `slow` play has real time between its frames, and what the timers queue
 * comes only once the next call has begun.
 */
async function play(page, name, scene, pass, slow = false) {
  let now = 0;
  const settle = async (ms) => {
    for (let t = 0; t < ms; t += SETTLE_STEP_MS) {
      const span = Math.min(SETTLE_STEP_MS, ms - t);
      await page.clock.runFor(span);
      now += span;
      await page.evaluate(
        async ([at, late]) => {
          globalThis.__lateWork.release();
          await globalThis.__line.tick(at);
          if (late) globalThis.__lateWork.hold();
        },
        [now, slow],
      );
    }
  };
  await page.evaluate(() => globalThis.__line.clear());
  await settle(CLEAR_MS);
  await page.evaluate((shown) => globalThis.__line.show(shown, -1), name);
  await settle(SETTLE_MS);
  const frames = [];
  let next = 0;
  // The frame before the first change is read too, so a change at 0 ms has a frame to differ from.
  // The settle already moved the line's clock to `now`, so that first frame does not move it again.
  for (let t = -FRAME_MS; t <= scene.watchMs; t += FRAME_MS) {
    const due = [];
    for (; next < scene.steps.length && scene.steps[next] <= t; next += 1) due.push(next);
    const read = await page.evaluate(
      async ([shown, steps, at, moved, late]) => {
        globalThis.__lateWork.release();
        const shows = await globalThis.__line.frame(shown, steps, at, moved);
        if (late) globalThis.__lateWork.hold();
        return shows;
      },
      [name, due, now, t > -FRAME_MS, slow],
    );
    const turned = read.dot?.tone !== frames.at(-1)?.dot?.tone;
    frames.push({ t, ...read });
    if (shots !== null) {
      const folder = join(shots, name);
      mkdirSync(folder, { recursive: true });
      // The line's own place, which has no key; each clause's place inside it names its clause.
      const box = await page.locator('[data-place=""]').boundingBox();
      await page.screenshot({
        clip: { x: box.x - 8, y: box.y - 6, width: box.width + 16, height: 34 },
        path: join(folder, `${pass}-${String(t).padStart(4, "0")}.png`),
      });
    }
    await page.clock.runFor(FRAME_MS);
    if (slow)
      await new Promise((done) => setTimeout(done, turned ? STEADY.changeMs : STEADY.pauseMs));
    now += FRAME_MS;
  }
  await page.evaluate(() => globalThis.__lateWork.release());
  return frames;
}

const directory = mkdtempSync(join(tmpdir(), "lervo-status-line-"));
let failures = 0;
let played = 0;
try {
  await buildPage("status-line", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const { scheme, late } of PASSES) {
      const pass = late === 0 ? scheme : `${scheme}-late-${late}`;
      const page = await browser.newPage({
        viewport: { width: 760, height: 720 },
        deviceScaleFactor: 2,
        colorScheme: scheme,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await page.addInitScript(holdPageWork);
        await page.clock.install({ time: 0 });
        await openServed(page, site);
        await page.waitForFunction(() => globalThis.__line !== undefined);
        // The installed clock flows on its own until it pauses; from here only the driver moves it.
        await page.clock.pauseAt(10 * 60 * 1000);
        await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), scheme);
        await page.evaluate((frames) => globalThis.__line.late(frames), late);
        const scenes = await page.evaluate(() => globalThis.__line.scenes);
        if (options.scene !== undefined && scenes[options.scene] === undefined)
          throw new Error(`no scene ${options.scene}`);
        for (const [name, scene] of Object.entries(scenes)) {
          if (options.scene !== undefined && name !== options.scene) continue;
          const frames = await play(page, name, scene, pass);
          const findings = findingsOf(judge(frames, scene.settlesBy, scene.tones));
          // Old words never go before the new show: they cross in one place.
          const hollow = hollows(frames);
          if (hollow.length > 0)
            findings.push(
              `hollow at ${hollow.join(", ")}: the sentence or a clause shows no words between old and new`,
            );
          // Words the line turns back from above half never show whole.
          const whole = scene.fleeting === undefined ? [] : wholeAt(frames, scene.fleeting);
          if (whole.length > 0)
            findings.push(
              `whole at ${whole.join(", ")}: ${scene.fleeting} showed though the line turned back from it`,
            );
          if (STEADY.scenes.has(name)) {
            const slow = await play(page, name, scene, `${pass}-slow`, true);
            // Each frame that differs names the first value that differs, read as usual and slow.
            const apart = frames.flatMap((frame, at) => {
              const differs = steadyApart(frame, slow[at], "");
              return differs === undefined ? [] : [`${frame.t}${differs}`];
            });
            if (apart.length > 0)
              findings.push(
                `steady: ${apart.length} of ${frames.length} frames differ on a slow host, at ${apart.join("; ")}`,
              );
          }
          played += 1;
          failures += findings.length === 0 ? 0 : 1;
          process.stdout.write(
            `${findings.length === 0 ? "ok     " : "FAILED "} ${name} ${pass}${findings.map((each) => `\n        ${each}`).join("")}\n`,
          );
        }
        if (errors.length > 0) throw new Error(errors.join("; "));
      } finally {
        await page.close();
      }
    }
    if (options.scene === undefined)
      for (const scheme of ["light", "dark"]) {
        const findings = await paintedFindings(browser, site, scheme);
        failures += findings.length === 0 ? 0 : 1;
        process.stdout.write(
          `${findings.length === 0 ? "ok     " : "FAILED "} painted ${scheme}${findings.map((each) => `\n        ${each}`).join("")}\n`,
        );
      }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
// A run that played nothing proved nothing.
if (played === 0) throw new Error("no scene played");
process.stdout.write(`${played} scenes played, ${failures} with findings\n`);
process.exitCode = failures === 0 ? 0 : 1;
