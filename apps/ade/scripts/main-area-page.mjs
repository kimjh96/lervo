// The page of `test/harness/main-area` for the checks that run on it: `check-main-area.mjs`,
// `check-live-end.mjs`, and `check-reading.mjs`. Builds the page once, opens a fresh one in a headless WebKit for each check, and
// names each check that failed.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scenesToRun } from "./check-part.mjs";
import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { boundWaits, settle, watchTimers } from "./page-settle.mjs";

const HEIGHT = 700;
const RESIZE_LOOP = "ResizeObserver loop completed with undelivered notifications";
/** A conversation short enough to show its end at once, and long enough to reach the dock. */
export const ENDED = 40;

/** Shows `view` in `theme`, with `ending` as what the conversation ends with, and waits for rest. */
export const show = async (page, view, theme, ending, limit) => {
  await page.evaluate(
    ([shown, mode, end]) => globalThis.__mainArea.show(shown, mode, end ?? undefined),
    [view, theme, ending ?? null],
  );
  await settle(page, { limit });
};

/**
 * Runs each named check of the part asked for on its own page, and gives the exit code: 0 when all
 * passed, else 1.
 */
export async function runMainAreaChecks(checks) {
  const scenes = scenesToRun(checks);
  const directory = mkdtempSync(join(tmpdir(), "lervo-main-area-"));
  let failed = 0;
  try {
    await buildPage("main-area", directory);
    const site = await serve(directory);
    const browser = await (await webkit()).launch();
    try {
      for (const [name, check] of scenes) {
        const page = await browser.newPage({ viewport: { width: 1200, height: HEIGHT } });
        const errors = [];
        // The virtualizer measures rows as they mount, and WebKit reports the measures it delivers
        // in the next frame as an error event; nothing failed.
        page.on("pageerror", (error) => {
          if (!String(error).includes(RESIZE_LOOP)) errors.push(String(error));
        });
        try {
          await watchTimers(page);
          await boundWaits(page);
          await openServed(page, site);
          await page.waitForFunction(() => globalThis.__mainArea !== undefined);
          await check(page);
          assert.deepEqual(errors, []);
          process.stdout.write(`ok      ${name}\n`);
        } catch (error) {
          failed += 1;
          process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
          // A page error that unmounted the app fails the next query, not the error check: name it.
          for (const pageError of errors)
            process.stdout.write(`        page error: ${pageError}\n`);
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
  return failed === 0 ? 0 : 1;
}
