// The reading check (ADE convention, "Testing"): what a reader's own scrolling meets in a long
// conversation, on the page of `test/harness/main-area` in a headless WebKit. No row goes back up as
// earlier pages land, whatever the window's width was when a row was measured; a scroll draws only
// the rows it mounts; a key moves the view; and the live end is left or kept as the reader chose,
// however late the page tells a place. Each file named `*-checks.mjs` it imports says at its top
// what it checks.
//
// It runs apart from `check-main-area.mjs` because the two together took 793 to 883 s of the ADE
// conversation job's 900 s (pli_defd22d1).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-reading.mjs
import { drawnRowsChecks } from "./drawn-rows-checks.mjs";
import { firstRowChecks } from "./first-row-checks.mjs";
import { joinedHistoryChecks } from "./joined-history-checks.mjs";
import { keyScrollChecks } from "./key-scroll-checks.mjs";
import { latePlaceChecks } from "./late-place-checks.mjs";
import { ENDED, runMainAreaChecks, show } from "./main-area-page.mjs";
import { settle } from "./page-settle.mjs";
import { readingChecks } from "./reading-checks.mjs";
import { resizeChecks } from "./resize-checks.mjs";
import { returnedEndChecks } from "./returned-end-checks.mjs";

const checks = Object.fromEntries([
  ...readingChecks(settle),
  ...drawnRowsChecks(settle),
  ...firstRowChecks(settle),
  ...joinedHistoryChecks(settle),
  ...resizeChecks(settle),
  ...["light", "dark"].flatMap((theme) => [
    ...keyScrollChecks(theme),
    ...latePlaceChecks(theme, (page) => show(page, ENDED, theme)),
    ...returnedEndChecks(theme, (page) => show(page, ENDED, theme)),
  ]),
]);

process.exitCode = await runMainAreaChecks(checks);
