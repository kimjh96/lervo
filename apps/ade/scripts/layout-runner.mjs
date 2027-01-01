// Runs layout scenes on the page of `test/harness/layout` in a headless WebKit: each scene gets a fresh
// page in one browser, and a page error fails the scene that raised it. Each scene's line says how
// long it took, and a scene that outruns `SCENE_MS` fails with where its list stood: a scene once
// ran silent until CI cancelled the job at its limit, four times, and left no evidence of where it
// stopped (CI on #1678).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scenesToRun } from "./check-part.mjs";
import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { HEIGHT, WIDE } from "./layout-working-line.mjs";
import { watchTimers } from "./page-settle.mjs";

/* global document, getComputedStyle -- handed to the page */

/**
 * The most one scene may take: a third of a layout job's 15 minutes on CI, so a scene that hangs
 * fails with its line before the job is cancelled.
 */
const SCENE_MS = 5 * 60 * 1000;
/** How long a page that outran its scene has to say where its list stood. */
const STANDING_MS = 10 * 1000;

/** Where the page's list stood when a scene outran its time; unknown when the page cannot say. */
const standing = (page) => {
  let timer;
  const silent = new Promise((done) => {
    timer = setTimeout(() => done("unknown (the page did not answer)"), STANDING_MS);
  });
  const read = page
    .evaluate(() => {
      const log = document.querySelector('[role="log"]');
      if (log === null) return "no list";
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      return JSON.stringify({
        scrollTop: scroller?.scrollTop ?? null,
        scrollHeight: scroller?.scrollHeight ?? null,
        clientHeight: scroller?.clientHeight ?? null,
        live: scroller?.dataset.live ?? null,
        rows: log.querySelectorAll("[data-index]").length,
      });
    })
    .catch((error) => `unknown (${String(error)})`);
  return Promise.race([read, silent]).finally(() => clearTimeout(timer));
};

/** Runs `check`, or fails once it outran `SCENE_MS`, with where the list stood. */
const bounded = async (page, check) => {
  let timer;
  const running = check(page);
  const outran = new Promise((_, reject) => {
    timer = setTimeout(() => {
      void standing(page).then((where) =>
        reject(
          new Error(`the scene did not finish within ${String(SCENE_MS / 1000)} s; list: ${where}`),
        ),
      );
    }, SCENE_MS);
  });
  try {
    await Promise.race([running, outran]);
  } finally {
    clearTimeout(timer);
    // A scene that outran its time goes on to fail on the page the runner closes; the runner has
    // reported it already, and a rejection nobody awaits would end the process.
    running.catch(() => undefined);
  }
};

/** Runs the scenes of the part asked for, prints each one's result, and sets the exit code. */
export const runLayoutChecks = async (checks) => {
  const scenes = scenesToRun(checks);
  const directory = mkdtempSync(join(tmpdir(), "lervo-layout-"));
  let failed = 0;
  try {
    await buildPage("layout", directory);
    const site = await serve(directory);
    const browser = await (await webkit()).launch();
    try {
      for (const [name, check] of scenes) {
        const page = await browser.newPage({ viewport: { width: WIDE, height: HEIGHT } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(String(error)));
        const began = performance.now();
        const took = () => `${((performance.now() - began) / 1000).toFixed(1)} s`;
        try {
          await watchTimers(page);
          await openServed(page, site);
          await page.waitForFunction(() => globalThis.__layout !== undefined);
          await bounded(page, check);
          assert.deepEqual(errors, []);
          process.stdout.write(`ok      ${name} (${took()})\n`);
        } catch (error) {
          failed += 1;
          process.stdout.write(`FAILED  ${name} (${took()})\n        ${error.message}\n`);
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
};
