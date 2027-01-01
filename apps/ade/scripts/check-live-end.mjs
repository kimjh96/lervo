// The live end check (ADE convention, "Testing"): what a conversation does at its newest rows as
// more comes, on the page of `test/harness/main-area` in a headless WebKit, in light and dark. What
// arrives only raises the rows there, each opening its space once; a line that comes late moves no
// row in view it should not; and the view stays at the end, or where the reader left it. The files
// `live-end-checks.mjs` imports each say at their top what they check.
//
// It runs apart from `check-main-area.mjs` because the two together passed the 900 s of the ADE
// conversation job, 419 s of them these scenes (PR #3219).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-live-end.mjs
import { crossingArrivalsChecks } from "./crossing-arrivals-checks.mjs";
import { liveEndChecks } from "./live-end-checks.mjs";
import { ENDED, runMainAreaChecks, show } from "./main-area-page.mjs";
import { questionRoomChecks } from "./question-room-checks.mjs";
import { repeatedMessageChecks } from "./repeated-message-checks.mjs";

const checks = Object.fromEntries(
  ["light", "dark"].flatMap((theme) => [
    ...crossingArrivalsChecks(theme),
    ...questionRoomChecks(theme),
    ...repeatedMessageChecks(theme),
    ...liveEndChecks(theme, ENDED, (page) => show(page, ENDED, theme)),
  ]),
);

process.exitCode = await runMainAreaChecks(checks);
