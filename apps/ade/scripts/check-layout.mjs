// The layout check (Lervo ADE rooms, "The working line"). It builds the page of `harness/layout`,
// opens it in a headless WebKit, and checks what only a real layout shows: the working line keeps its words, list, and height at
// every count and width (`layout-working-line.mjs`). It also opens and folds a message nobody can
// tell the agent got, whose caret must stay while it is open (`layout-unsure.mjs`), keeps the opened
// list within the line and the window (`layout-list-width.mjs`), keeps each tool line to one line
// (`layout-tool-lines.mjs`), keeps one room at every change of speaker (`layout-speakers.mjs`), and
// keeps a line the person opens or closes where it stands (`layout-following.mjs`). It lets the
// launch view and the sidebar's moved and unfolded rows end on their own fades (`layout-marks.mjs`),
// plays a sidebar arrival once, not again after switching projects and back (`layout-arrivals.mjs`),
// closes mention suggestions every way a person does (`layout-mentions.mjs`), and shows a finished
// turn's time with or without the core's summaries (`layout-turn-time.mjs`).
// Fonts differ between machines, so no check names a width in pixels.
//
// Without the setting below, the install also removes browsers in the shared folder that it takes
// for unused, such as another tool's.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-layout.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { arrivalChecks } from "./layout-arrivals.mjs";
import { footerNoticeChecks } from "./layout-footer-notice.mjs";
import { earlierChecks } from "./layout-earlier.mjs";
import { landingChecks } from "./layout-landings.mjs";
import { followingChecks } from "./layout-following.mjs";
import { liveEndChecks } from "./layout-live-end.mjs";
import { marksChecks } from "./layout-marks.mjs";
import { mentionChecks } from "./layout-mentions.mjs";
import { speakerChecks } from "./layout-speakers.mjs";
import { toolLineChecks } from "./layout-tool-lines.mjs";
import { turnTimeChecks } from "./layout-turn-time.mjs";
import { unsureChecks } from "./layout-unsure.mjs";
import { HEIGHT, WIDE, workingLineChecks } from "./layout-working-line.mjs";

const checks = {
  ...workingLineChecks,
  ...toolLineChecks,
  ...unsureChecks,
  ...speakerChecks,
  ...footerNoticeChecks,
  ...followingChecks,
  ...earlierChecks,
  ...landingChecks,
  ...liveEndChecks,
  ...marksChecks,
  ...arrivalChecks,
  ...mentionChecks,
  ...turnTimeChecks,
};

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
