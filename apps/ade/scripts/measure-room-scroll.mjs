// The layout harness's long conversation, scrolled the ways a reader scrolls (ADE performance,
// "Measurement"; pli_dff9c730). It builds the page of `harness/layout`, opens its long room in a
// headless WebKit, and scrolls it frame by frame: a slow mouse wheel, a trackpad swipe with its
// momentum, a fast flick, a read up through every earlier page, page keys up to the start and
// down again to the live end, and a rest a little above the reply an agent streams at the live
// end. Each frame records how long it
// took, how long the page worked before the frame's callbacks and after them, where the list stood,
// how far the reader asked it to move, and how far the row they held moved. A frame longer than
// one display frame is a stutter; a held row that moves by anything but the scroll is a jump.
//
// It opens no window, so it can run while the Mac is in use; a busy Mac still raises its figures,
// so it measures every build in turn within each round and reports the median of the rounds.
// Once an action ends it records what the page holds: the resident memory of the headless WebKit
// processes it started, and the elements of its document. The JavaScript heap alone is not
// readable in WebKit. Sending, and sending again after the session ended, need a session host the
// page does not have; they are reported as unknown.
//
//   node scripts/measure-room-scroll.mjs build <directory>
//   node scripts/measure-room-scroll.mjs measure [--rounds 3] [--only <action>] [--frames] \
//     <label>=<directory>... > results.json
/* global document, Element, getComputedStyle, KeyboardEvent, requestAnimationFrame, WheelEvent -- in the page */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";

const FRAME_MS = 1000 / 60;
const VIEWPORT = { width: 1600, height: 900 };
/** A Retina display's two device pixels a point, as the owner's 4K display draws the window. */
const SCALE = 2;
/** How far a held row may stray in a frame and still read as standing still: subpixel rounding. */
const STILL_PX = 1;
/** How long the page takes to settle at its live end before a scroll starts. */
const SETTLE_MS = 1500;

/** A swipe whose speed falls off as a trackpad's momentum does, from `speed` pixels a frame. */
function momentum(speed, falloff) {
  const steps = [];
  for (let step = speed; step >= 0.5; step *= falloff) steps.push(step);
  return steps;
}

const repeat = (times, steps, rest) =>
  Array.from({ length: times }, () => [...steps, ...Array.from({ length: rest }, () => 0)]).flat();

/** How far a page key scrolls: most of the view, as WebKit pages it. */
const PAGE_PX = 640;
/** How many frames a reader waits after each page key, reading what it brought. */
const PAGE_READ_FRAMES = 11;
/** The most frames a read to the start and back may take, so a list that never ends fails. */
const MAX_FRAMES = 20000;

/**
 * Each action: the pixels the reader scrolls up in each frame, `untilStart` for a read up to the
 * start, `back` for one that then scrolls the same steps down until the live end, and `key` for a
 * page key rather than a wheel.
 */
const ACTIONS = {
  // A mouse wheel turned slowly: one notch every tenth frame.
  "slow wheel": { steps: repeat(60, [40], 9) },
  // A trackpad: a swipe of fractional steps that slows, then a pause, again and again.
  trackpad: { steps: repeat(8, momentum(30, 0.95), 20) },
  // A fast flick: large steps that slow, three times.
  "fast flick": { steps: repeat(3, momentum(220, 0.96), 10) },
  // A steady read up to the conversation's start, through every earlier page as it lands.
  "earlier pages": { steps: Array.from({ length: 1800 }, () => 24), untilStart: true },
  // Page Up to the conversation's start, then Page Down back to the live end, through every later
  // page that lands below the reader on the way (pli_39f42f88).
  "page keys": {
    steps: [PAGE_PX, ...Array.from({ length: PAGE_READ_FRAMES }, () => 0)],
    untilStart: true,
    back: true,
    key: true,
  },
  // A few wheel notches up from the live end, then a long rest while the agent's reply streams
  // below: the row the reader rests on stays where it is (pli_39f42f88).
  "streaming below": { steps: [...repeat(6, [40], 9), ...Array.from({ length: 300 }, () => 0)] },
};

/** Not measured here: the page has no session host to send through or to end a session. */
const UNMEASURED = ["send", "send after the session ended"];

/** Scrolls the page's conversation by `steps`, one a frame, and returns every frame's figures. */
const scroll = (page, action) =>
  page.evaluate(
    ({ steps, untilStart, back, key, limit, STILL }) =>
      new Promise((done) => {
        const log = document.querySelector('[role="log"]');
        let scroller = log;
        while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
          scroller = scroller.parentElement;
        const view = scroller.getBoundingClientRect();
        const middle = (view.top + view.bottom) / 2;
        const nearestMiddle = () => {
          let near = null;
          let distance = Infinity;
          for (const row of log.querySelectorAll("[data-index]")) {
            const box = row.getBoundingClientRect();
            if (box.bottom < view.top || box.top > view.bottom) continue;
            if (Math.abs(box.top - middle) < distance) {
              near = row;
              distance = Math.abs(box.top - middle);
            }
          }
          return near;
        };
        // Every scroll the list writes itself while the reader scrolls: on a real window each one
        // races the platform's own scrolling, which moved the list on since the page last heard.
        let writes = 0;
        let ours = false;
        const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
        Object.defineProperty(scroller, "scrollTop", {
          configurable: true,
          get: () => top.get.call(scroller),
          set: (value) => {
            if (!ours) writes += 1;
            top.set.call(scroller, value);
          },
        });
        for (const name of ["scrollBy", "scrollTo"]) {
          const write = Element.prototype[name];
          scroller[name] = (...values) => {
            writes += 1;
            write.apply(scroller, values);
          };
        }
        const frames = [];
        let previous = null;
        let held = null;
        let heldTop = null;
        let asked = 0;
        let index = 0;
        let atStart = 0;
        let atEnd = 0;
        // Set once a read that comes `back` reached the start: its steps scroll down from there.
        let down = false;
        const tick = (timestamp) => {
          const started = performance.now();
          if (previous !== null) {
            const kept = held?.isConnected === true;
            frames.push({
              dt: timestamp - previous,
              before: started - timestamp,
              scrollTop: scroller.scrollTop,
              asked,
              moved: kept ? held.getBoundingClientRect().top - heldTop : null,
              // At the live end the list follows the agent's reply, which moves the rows by its
              // growth, not by a jump.
              live: scroller.dataset.live === "true",
              rows: log.querySelectorAll("[data-index]").length,
              writes,
            });
            writes = 0;
          }
          previous = timestamp;
          // A list that lays out from its end scrolls up to below zero, where its start is.
          const start =
            getComputedStyle(scroller).flexDirection === "column-reverse"
              ? scroller.clientHeight - scroller.scrollHeight
              : 0;
          atStart = scroller.scrollTop === start ? atStart + 1 : 0;
          atEnd = down && Math.abs(scroller.scrollTop) <= STILL ? atEnd + 1 : 0;
          if (back && !down && atStart > 30) down = true;
          const step = back ? steps[index % steps.length] : steps[index];
          index += 1;
          if (
            step === undefined ||
            frames.length >= limit ||
            (untilStart && !back && atStart > 30) ||
            atEnd > 30
          ) {
            done(frames);
            return;
          }
          const by = down ? -step : step;
          held = nearestMiddle();
          heldTop = held?.getBoundingClientRect().top ?? null;
          const from = scroller.scrollTop;
          if (by !== 0) {
            scroller.dispatchEvent(
              key
                ? new KeyboardEvent("keydown", {
                    key: by > 0 ? "PageUp" : "PageDown",
                    bubbles: true,
                  })
                : new WheelEvent("wheel", { deltaY: -by, bubbles: true }),
            );
            ours = true;
            scroller.scrollTop = from - by;
            ours = false;
          }
          // What the platform scrolled, its own rounding included.
          asked = from - scroller.scrollTop;
          // The work after this frame's callbacks, its layout and measuring, ends before the next task.
          const after = performance.now();
          setTimeout(() => {
            const last = frames.at(-1);
            if (last !== undefined && last.after === undefined)
              last.after = performance.now() - after;
          });
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { ...action, limit: MAX_FRAMES, STILL: STILL_PX },
  );

const percentile = (values, share) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)];
};
const round = (value) => (value === null ? null : Math.round(value * 10) / 10);

/** One action's figures from its frames. */
function figures(frames) {
  const dts = frames.map((frame) => frame.dt);
  const jumps = frames.filter(
    (frame) =>
      !frame.live && frame.moved !== null && Math.abs(frame.moved - frame.asked) >= STILL_PX,
  );
  return {
    frames: frames.length,
    frameP50Ms: round(percentile(dts, 0.5)),
    frameP95Ms: round(percentile(dts, 0.95)),
    frameMaxMs: round(Math.max(...dts)),
    longFrames: dts.filter((dt) => dt > FRAME_MS * 1.5).length,
    beforeP95Ms: round(
      percentile(
        frames.map((frame) => frame.before),
        0.95,
      ),
    ),
    afterP95Ms: round(
      percentile(
        frames.map((frame) => frame.after ?? 0),
        0.95,
      ),
    ),
    listWrites: frames.reduce((total, frame) => total + frame.writes, 0),
    framesWithWrites: frames.filter((frame) => frame.writes > 0).length,
    jumps: jumps.length,
    jumpMaxPx: round(Math.max(0, ...jumps.map((frame) => Math.abs(frame.moved - frame.asked)))),
    rowsMax: Math.max(...frames.map((frame) => frame.rows)),
    endScrollTop: round(frames.at(-1)?.scrollTop ?? null),
  };
}

/** The headless WebKit's processes: their path lies in Playwright's browser cache. */
const HEADLESS_WEBKIT = "ms-playwright/webkit";

/** The resident kilobytes of every headless WebKit process, by process id. */
function headlessWebkit() {
  return new Map(
    execFileSync("ps", ["-A", "-o", "pid=,rss=,comm="], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/u))
      .filter((match) => match !== null && match[3].includes(HEADLESS_WEBKIT))
      .map(([, pid, rss]) => [Number(pid), Number(rss)]),
  );
}

/**
 * What the page holds once an action ends: the resident megabytes of the WebKit processes this
 * launch started, and the elements its document holds. Another headless WebKit that starts during
 * the action counts too; the rounds' median keeps one such stray launch out of the figure.
 */
async function held(page, before) {
  const started = [...headlessWebkit()].filter(([pid]) => !before.has(pid));
  const kilobytes = started.reduce((total, [, rss]) => total + rss, 0);
  return {
    residentMb: started.length === 0 ? null : round(kilobytes / 1024),
    elements: await page.evaluate(() => document.getElementsByTagName("*").length),
  };
}

/** Opens a built page, shows its long room at the live end, and runs one action on it. */
async function measureOnce(directory, steps) {
  const site = await serve(directory, { isolated: true });
  const before = headlessWebkit();
  const browser = await (await webkit()).launch();
  try {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: SCALE });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await openServed(page, site);
    await page.waitForFunction(() => globalThis.__layout !== undefined);
    await page.evaluate(() => globalThis.__layout.earlier());
    await page.waitForSelector('[role="log"] [data-index]');
    await page.waitForTimeout(SETTLE_MS);
    const frames = await scroll(page, steps);
    if (errors.length > 0) throw new Error(`the page failed: ${errors.join("; ")}`);
    return { frames, held: await held(page, before) };
  } finally {
    await browser.close();
    site.close();
  }
}

const median = (values) => percentile(values, 0.5);

async function measure(builds, rounds, only, keepFrames) {
  const actions = Object.entries(ACTIONS).filter(([name]) => only === undefined || name === only);
  if (actions.length === 0) throw new Error(`No action is named "${only}".`);
  const results = {};
  for (let turn = 0; turn < rounds; turn += 1) {
    for (const [name, action] of actions) {
      // The builds alternate their order, so neither always runs on the warmer machine.
      const order = turn % 2 === 0 ? builds : [...builds].reverse();
      for (const [label, directory] of order) {
        process.stderr.write(`round ${turn + 1}: ${name}, ${label}\n`);
        const { frames, held } = await measureOnce(directory, action);
        const entry = ((results[label] ??= {})[name] ??= { rounds: [] });
        entry.rounds.push({ ...figures(frames), ...held });
        if (keepFrames) (entry.frames ??= []).push(frames);
      }
    }
  }
  for (const byAction of Object.values(results)) {
    for (const entry of Object.values(byAction)) {
      entry.median = Object.fromEntries(
        Object.keys(entry.rounds[0]).map((key) => [
          key,
          round(median(entry.rounds.map((figure) => figure[key]))),
        ]),
      );
    }
    for (const name of UNMEASURED) byAction[name] = "unknown: the page has no session host";
  }
  return results;
}

function buildsFrom(argumentsList) {
  return argumentsList
    .filter((argument) => argument.includes("="))
    .map((argument) => {
      const [label, directory] = argument.split("=");
      if (!existsSync(join(directory, "index.html")))
        throw new Error(`${directory} holds no built harness page; run build first.`);
      return [label, directory];
    });
}

const [command, ...rest] = process.argv.slice(2);
if (command === "build" && rest[0] !== undefined) {
  await buildPage("layout", rest[0]);
} else if (command === "measure") {
  const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const rounds = Number(option("--rounds") ?? 3);
  const results = await measure(
    buildsFrom(rest),
    rounds,
    option("--only"),
    rest.includes("--frames"),
  );
  process.stdout.write(`${JSON.stringify({ frameMs: FRAME_MS, rounds, results }, null, 2)}\n`);
} else {
  process.stderr.write("Usage: see the header of scripts/measure-room-scroll.mjs.\n");
  process.exit(2);
}
