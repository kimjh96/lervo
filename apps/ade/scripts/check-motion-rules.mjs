// The motion rules check (ADE motion, "The six motion rules"). It builds the page of
// `test/harness/motion`, opens it in a headless WebKit with a fake clock, plays each scene's changes on
// real components, and reads every 16 ms frame. The page moves every animation to the virtual time
// by itself, so a slow runner reads the same frames as a fast one. Headless WebKit draws no blur,
// so the check reads computed values only.
//
// A scene that breaks a rule fails unless `motion-rules-baseline.json` lists it as `scene:rule`; a
// listed one that passes fails too, so the baseline only shrinks, as the long-function registry
// does. `--frames <scene>` prints a scene's frames instead, as evidence for the audit, and
// `--shots <directory>` saves a picture of each scene's place every 32 ms, in light and in dark,
// as `<scene>/<scheme>-<ms>.png`, for a designer to read the frames by eye; with `--frames
// <scene>`, it saves that scene's every 16 ms frame instead.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-motion-rules.mjs
/* global document, ResizeObserver -- handed to the page */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { againstBaseline, brokenRules, DWELL_MS } from "./motion-rules.mjs";
import { SCENES } from "./motion-rules-scenes.mjs";

const FRAME_MS = 16;
/** How long the first state settles before a scene's changes, in virtual milliseconds. */
const SETTLE_MS = 1200;

const labelOf = (scene) => scene.label ?? scene.name;

/**
 * Lets the page run its tasks and two rendering updates, where animation events are sent. The fake
 * clock holds frame callbacks, so a resize observation, which the update sends after animation
 * events, marks each one. What an update starts is held where it stands right after it, so the
 * real time the runner takes until the next frame moves nothing.
 */
const settle = (page) =>
  page.evaluate(async () => {
    // One mark outside the scene, whose width each update changes; the callback changes nothing.
    const state = (globalThis.__updates ??= { mark: document.createElement("div"), waiting: [] });
    if (state.mark.isConnected === false) {
      state.mark.style.cssText = "position: fixed; inset-block-start: 0; block-size: 1px";
      document.body.append(state.mark);
      new ResizeObserver(() => state.waiting.splice(0).forEach((done) => done())).observe(
        state.mark,
      );
    }
    const update = () =>
      new Promise((done) => {
        state.waiting.push(done);
        state.mark.style.inlineSize = state.mark.style.inlineSize === "1px" ? "2px" : "1px";
      });
    // A task between updates, so no width changes while observations are still being sent.
    const task = () =>
      new Promise((done) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = done;
        channel.port2.postMessage(null);
      });
    await task();
    await update();
    globalThis.__motion.hold();
    await task();
    await update();
    globalThis.__motion.hold();
    await task();
    globalThis.__motion.hold();
  });

/**
 * Plays a scene and returns its frames, each at its time from the scene's first change. `shoot`
 * saves a picture at each frame time; with `late`, a rendering update runs right after the mount
 * is shown, as a loaded runner may run one, and the first paint's verdict must not change with it.
 */
async function play(page, scene, { shoot = async () => {}, late = false } = {}) {
  const show = (state) =>
    page.evaluate(([name, index]) => globalThis.__motion.show(name, index), [scene.name, state]);
  const frame = (now) =>
    page.evaluate(
      ([at, reading]) => globalThis.__motion.frame(at, reading),
      [now, scene.reading ?? {}],
    );
  await show(scene.start ?? 0);
  for (let now = 0; now < SETTLE_MS; now += 4 * FRAME_MS) {
    await settle(page);
    await frame(now);
    await page.clock.runFor(4 * FRAME_MS);
  }
  const frames = [];
  const events = [...scene.events];
  const until = Math.max(scene.until, scene.seen === undefined ? 0 : 400 + DWELL_MS);
  for (let t = -FRAME_MS; t <= until; t += FRAME_MS) {
    while (events.length > 0 && events[0][0] <= t) {
      const [at, state] = events.shift();
      if (at !== scene.mount) {
        await show(state);
        continue;
      }
      // What the mount paints first: rendered and laid out, before any later task or update. It is
      // read in the task that renders it; read in a later call, a rendering update the runner
      // happened to run in between could already hold a resize observation's change.
      const first = await page.evaluate(
        ([name, index, at, reading]) => globalThis.__motion.showFirst(name, index, at, reading),
        [scene.name, state, SETTLE_MS + t, scene.reading ?? {}],
      );
      frames.push({ t, first: true, ...first });
      if (late) await settle(page);
    }
    await settle(page);
    frames.push({ t, ...(await frame(SETTLE_MS + t)) });
    await shoot(t);
    await page.clock.runFor(FRAME_MS);
  }
  return frames;
}

const here = dirname(fileURLToPath(import.meta.url));
const baseline = JSON.parse(readFileSync(join(here, "motion-rules-baseline.json"), "utf8"));
// Each option takes the value right after it, and anything else is refused: the last argument read
// as the directory once made a stray argument the folder the pictures went to.
const { values: options } = parseArgs({
  options: { frames: { type: "string" }, shots: { type: "string" } },
  strict: true,
  allowPositionals: false,
});
const only = options.frames ?? null;
if (options.shots?.startsWith("-") === true)
  throw new Error(`--shots needs a directory, not ${options.shots}`);
const shots = options.shots === undefined ? null : resolve(options.shots);
const SCHEMES = shots === null ? [null] : ["light", "dark"];
const directory = mkdtempSync(join(tmpdir(), "lervo-motion-"));
const failed = [];
let broken = 0;
try {
  await buildPage("motion", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [scene, scheme] of SCENES.filter(
      (each) => only === null || labelOf(each) === only,
    ).flatMap((each) => SCHEMES.map((one) => [each, one]))) {
      const page = await browser.newPage({
        viewport: { width: 1200, height: 800 },
        ...(scheme === null ? {} : { colorScheme: scheme }),
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await page.clock.install({ time: 0 });
        await openServed(page, site);
        await page.waitForFunction(() => globalThis.__motion !== undefined);
        // The installed clock flows on its own until it pauses; from here only the driver moves it.
        await page.clock.pauseAt(10 * 60 * 1000);
        const shoot = async (t) => {
          if (shots === null || t % ((only === null ? 2 : 1) * FRAME_MS) !== 0) return;
          const folder = join(shots, labelOf(scene));
          mkdirSync(folder, { recursive: true });
          // A fixed region around the place, so an empty place shows too and frames line up.
          const clip = await page.evaluate((theme) => {
            document.documentElement.dataset.theme = theme;
            const box = document.querySelector("[data-place]").getBoundingClientRect();
            return { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: 200 };
          }, scheme);
          await page.screenshot({
            clip,
            path: join(folder, `${scheme}-${String(t).padStart(4, "0")}.png`),
          });
        };
        const frames = await play(page, scene, { shoot });
        if (errors.length > 0) throw new Error(errors.join("; "));
        if (shots !== null) {
          process.stdout.write(`shot    ${labelOf(scene)} ${scheme}\n`);
          continue;
        }
        // A first paint's verdict holds whatever the runner's load: the same scene with a rendering
        // update right after its mount must break the same rules (pli_d701569d).
        if (only === null && scene.mount !== undefined) {
          const again = await browser.newPage({ viewport: { width: 1200, height: 800 } });
          try {
            await again.clock.install({ time: 0 });
            await openServed(again, site);
            await again.waitForFunction(() => globalThis.__motion !== undefined);
            await again.clock.pauseAt(10 * 60 * 1000);
            const late = await play(again, scene, { late: true });
            const rulesOf = (each) =>
              brokenRules(each, scene)
                .map((result) => result.rule)
                .filter((rule) => scene.rules.includes(rule))
                .join(",");
            if (rulesOf(late) !== rulesOf(frames))
              throw new Error(
                `the first paint's verdict depends on the runner: rules ${rulesOf(frames) || "none"} broken, ${rulesOf(late) || "none"} with a rendering update after the mount`,
              );
          } finally {
            await again.close();
          }
        }
        if (only !== null) {
          process.stdout.write(`${JSON.stringify(frames, null, 1)}\n`);
          continue;
        }
        const results = brokenRules(frames, scene);
        for (const rule of scene.rules) {
          const result = results.find((each) => each.rule === rule);
          const key = `${labelOf(scene)}:${rule}`;
          if (result !== undefined) failed.push(key);
          const mark =
            result === undefined ? "ok     " : baseline.includes(key) ? "known  " : "FAILED ";
          process.stdout.write(
            `${mark} ${key}${result === undefined ? "" : `  ${result.failure}`}\n`,
          );
        }
      } catch (error) {
        broken += 1;
        process.stdout.write(`FAILED  ${labelOf(scene)}\n        ${error.message}\n`);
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
const known = SCENES.flatMap((scene) => scene.rules.map((rule) => `${labelOf(scene)}:${rule}`));
const problems = only === null && shots === null ? againstBaseline(failed, baseline, known) : [];
for (const problem of problems) process.stdout.write(`FAILED  ${problem}\n`);
process.exitCode = problems.length === 0 && broken === 0 ? 0 : 1;
