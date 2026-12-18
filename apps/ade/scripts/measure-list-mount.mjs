// What a conversation window costs to show, build against build (ADE performance, "Measurement";
// pli_3e9050bc). Since b4e7feecc the list mounts every row above the view it has not measured in
// the commit that shows the view, so opening a window of a page, opening one of `MAX_WINDOW_ITEMS`
// as a reconnect brings, and a reconnect's newest page each mount more rows at once than the view
// holds. For each, in a headless WebKit, it reads how long the commit took, when the first frame
// after it painted, when the list last changed its rows or height, the longest frame until then,
// and how many rows the commit mounted. A page landing while the reader wheels is measured by
// `measure-room-scroll.mjs --only "earlier pages"`.
//
// It opens no window, so it can run while the Mac is in use; a busy Mac still raises its figures,
// so every build runs in turn within each round and the report gives p50 and p95 over the rounds.
//
//   node scripts/measure-room-scroll.mjs build <directory>     (once per build)
//   node scripts/measure-list-mount.mjs [--rounds 20] <label>=<directory>... > results.json
/* global document, getComputedStyle, requestAnimationFrame */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { openServed, serve, webkit } from "./harness-page.mjs";

const VIEWPORT = { width: 1600, height: 900 };
/** A Retina display's two device pixels a point, as the owner's 4K display draws the window. */
const SCALE = 2;
/** How many painted frames in a row must show the same rows and height for the list to be still. */
const STILL_FRAMES = 10;
/** The most frames a window may take to settle, so a list that never settles fails. */
const MAX_FRAMES = 600;

/**
 * Each case: the window it opens with, a page or the most a window holds (`model/window.ts`, read
 * from the page), and whether a reconnect follows the opening.
 */
const CASES = {
  "open a page": { opened: "page", reconnect: false },
  "open a reconnect's window": { opened: "most", reconnect: false },
  "reconnect's newest page": { opened: "page", reconnect: true },
};

/** Shows the case's window in the page, and reads what showing it cost. */
const show = (page, { opened, reconnect }) =>
  page.evaluate(
    async ({ opened, reconnect, still, limit }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const rows = () => document.querySelectorAll('[role="log"] [data-index]').length;
      const scroller = () => {
        let element = document.querySelector('[role="log"]');
        while (element !== null && !/auto|scroll/.test(getComputedStyle(element).overflowY))
          element = element.parentElement;
        return element;
      };
      // Settles the window and the list it shows, then reads one change from its start.
      const settle = async (started) => {
        let last = null;
        let changedAt = started;
        let previous = performance.now();
        let longest = 0;
        let rowsMax = 0;
        let same = 0;
        for (let count = 0; same < still; count += 1) {
          if (count === limit) throw new Error(`the list did not settle in ${limit} frames`);
          await frame();
          const now = performance.now();
          longest = Math.max(longest, now - previous);
          previous = now;
          const shown = rows();
          rowsMax = Math.max(rowsMax, shown);
          const state = `${shown}:${scroller()?.scrollHeight}`;
          if (state === last) same += 1;
          else {
            same = 0;
            last = state;
            changedAt = now;
          }
        }
        return { settledMs: changedAt - started, longestFrameMs: longest, rowsMax };
      };
      const measure = async (change) => {
        await frame();
        const started = performance.now();
        change();
        const commitMs = performance.now() - started;
        const rowsAtCommit = rows();
        await frame();
        await new Promise((done) => setTimeout(done));
        const firstFrameMs = performance.now() - started;
        return { commitMs, firstFrameMs, rowsAtCommit, ...(await settle(started)) };
      };
      const items = globalThis.__layout.windowItems()[opened];
      const opening = await measure(() => globalThis.__layout.earlier(items));
      return reconnect ? measure(() => globalThis.__layout.earlierReconnect()) : opening;
    },
    { opened, reconnect, still: STILL_FRAMES, limit: MAX_FRAMES },
  );

/** Opens a built page in its own WebKit and measures one case on it. */
async function measureOnce(directory, kind) {
  const site = await serve(directory, { isolated: true });
  const browser = await (await webkit()).launch();
  try {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: SCALE });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await openServed(page, site);
    await page.waitForFunction(() => globalThis.__layout !== undefined);
    const figures = await show(page, kind);
    if (errors.length > 0) throw new Error(`the page failed: ${errors.join("; ")}`);
    return figures;
  } finally {
    await browser.close();
    site.close();
  }
}

const round = (value) => (value === null ? null : Math.round(value * 100) / 100);

function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)];
}

async function measure(builds, rounds) {
  const results = {};
  for (let turn = 0; turn < rounds; turn += 1) {
    for (const [name, kind] of Object.entries(CASES)) {
      // The builds alternate their order, so neither always runs on the warmer machine.
      const order = turn % 2 === 0 ? builds : [...builds].reverse();
      for (const [label, directory] of order) {
        process.stderr.write(`round ${turn + 1}: ${name}, ${label}\n`);
        ((results[label] ??= {})[name] ??= { rounds: [] }).rounds.push(
          await measureOnce(directory, kind),
        );
      }
    }
  }
  for (const byCase of Object.values(results))
    for (const entry of Object.values(byCase))
      for (const [suffix, share] of [
        ["p50", 0.5],
        ["p95", 0.95],
      ])
        entry[suffix] = Object.fromEntries(
          Object.keys(entry.rounds[0]).map((key) => [
            key,
            round(
              percentile(
                entry.rounds.map((figures) => figures[key]),
                share,
              ),
            ),
          ]),
        );
  return results;
}

const rest = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const builds = rest
  .filter((argument) => argument.includes("="))
  .map((argument) => {
    const [label, directory] = argument.split("=");
    if (!existsSync(join(directory, "index.html")))
      throw new Error(`${directory} holds no built harness page; build it first.`);
    return [label, directory];
  });
if (builds.length === 0) {
  process.stderr.write("Usage: see the header of scripts/measure-list-mount.mjs.\n");
  process.exit(2);
}
const rounds = Number(option("--rounds") ?? 20);
process.stdout.write(
  `${JSON.stringify({ rounds, results: await measure(builds, rounds) }, null, 2)}\n`,
);
