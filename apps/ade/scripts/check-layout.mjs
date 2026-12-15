// The layout check (Lervo ADE rooms, "The working line"). It builds the page of `harness/layout`,
// opens it in a headless WebKit, and checks what only a real layout shows: the working line keeps its words, list, and height at
// every count and width (`layout-working-line.mjs`). It also opens and folds a message nobody can
// tell the agent got, whose caret must stay while it is open (`layout-unsure.mjs`), keeps the opened
// list within the line and the window (`layout-list-width.mjs`), keeps each tool line to one line
// (`layout-tool-lines.mjs`), keeps one room at every change of speaker (`layout-speakers.mjs`), and
// keeps a line the person opens or closes, and the row the reader reads when a row above it grows,
// where it stands (`layout-following.mjs`). It lets the
// launch view and the sidebar's moved and unfolded rows end on their own fades (`layout-marks.mjs`),
// plays a sidebar arrival once, not again after switching projects and back (`layout-arrivals.mjs`),
// closes mention suggestions every way a person does (`layout-mentions.mjs`), and shows a finished
// turn's time with or without the core's summaries (`layout-turn-time.mjs`). The scenes that read
// a long room's scroll step by step run in `check-scroll.mjs`, on their own CI runner: with them,
// this check outran its job's 15 minutes on Linux (2026-12-14).
// Fonts differ between machines, so no check names a width in pixels.
//
// Without the setting below, the install also removes browsers in the shared folder that it takes
// for unused, such as another tool's.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-layout.mjs
import { arrivalChecks } from "./layout-arrivals.mjs";
import { footerNoticeChecks } from "./layout-footer-notice.mjs";
import { followingChecks } from "./layout-following.mjs";
import { marksChecks } from "./layout-marks.mjs";
import { mentionChecks } from "./layout-mentions.mjs";
import { runLayoutChecks } from "./layout-runner.mjs";
import { speakerChecks } from "./layout-speakers.mjs";
import { toolLineChecks } from "./layout-tool-lines.mjs";
import { turnTimeChecks } from "./layout-turn-time.mjs";
import { unsureChecks } from "./layout-unsure.mjs";
import { workingLineChecks } from "./layout-working-line.mjs";

await runLayoutChecks({
  ...workingLineChecks,
  ...toolLineChecks,
  ...unsureChecks,
  ...speakerChecks,
  ...footerNoticeChecks,
  ...followingChecks,
  ...marksChecks,
  ...arrivalChecks,
  ...mentionChecks,
  ...turnTimeChecks,
});
