// Runs layout scenes on the page of `harness/layout` in a headless WebKit: each scene gets a fresh
// page in one browser, and a page error fails the scene that raised it. `check-layout.mjs` and
// `check-scroll.mjs` each run their own scenes with it, so each fits one CI job's limit.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { HEIGHT, WIDE } from "./layout-working-line.mjs";

/** Runs every scene of `checks`, prints each one's result, and sets the exit code. */
export const runLayoutChecks = async (checks) => {
  const directory = mkdtempSync(join(tmpdir(), "lervo-layout-"));
  let failed = 0;
  try {
    await buildPage("layout", directory);
    const site = await serve(directory);
    const browser = await (await webkit()).launch();
    try {
      for (const [name, check] of Object.entries(checks)) {
        const page = await browser.newPage({ viewport: { width: WIDE, height: HEIGHT } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(String(error)));
        try {
          await openServed(page, site);
          await page.waitForFunction(() => globalThis.__layout !== undefined);
          await check(page);
          assert.deepEqual(errors, []);
          process.stdout.write(`ok      ${name}\n`);
        } catch (error) {
          failed += 1;
          process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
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
