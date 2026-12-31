// The layout check (Lervo ADE rooms, "The working line"). It builds the page of `test/harness/layout`,
// opens it in a headless WebKit, and checks what only a real layout shows: the working line keeps its words, list, and height at
// every count and width (`layout-working-line.mjs`). It also opens and folds a message nobody can
// tell the agent got, whose caret must stay while it is open (`layout-unsure.mjs`), keeps the opened
// list within the line and the window (`layout-list-width.mjs`), keeps each tool line to one line
// (`layout-tool-lines.mjs`), and keeps one room at every change of speaker (`layout-speakers.mjs`).
// It lets the launch view and the sidebar's moved and unfolded rows end on their own fades, and sets a working
// row's marks in the middle of their ring (`layout-marks.mjs`),
// plays a sidebar arrival once, not again after switching projects and back (`layout-arrivals.mjs`),
// sets a question's choices as one list (`layout-options.mjs`),
// keeps a renamed title's fill off its parent's chevron and its open field's fill under a press
// (`layout-title.mjs`), keeps a held mention's hover tint with its words at 4.5:1
// (`layout-mention-tints.mjs`),
// closes mention suggestions every way a person does (`layout-mentions.mjs`),
// keeps the header still under every refusal to remove a workspace (`layout-removal.mjs`),
// names each folder a removal left (`layout-left-folders.mjs`),
// says what adding a project did with its provider hooks (`layout-added-hooks.mjs`),
// and opens and closes everything that opens in place on one motion (`layout-disclosures.mjs`).
// Fonts differ between machines, so no check names a width in pixels.
//
// Without the setting below, the install also removes browsers in the shared folder that it takes
// for unused, such as another tool's.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-layout.mjs
import { addedHooksChecks } from "./layout-added-hooks.mjs";
import { disclosureChecks } from "./layout-disclosures.mjs";
import { arrivalChecks } from "./layout-arrivals.mjs";
import { mentionTintChecks } from "./layout-mention-tints.mjs";
import { titleChecks } from "./layout-title.mjs";
import { footerNoticeChecks } from "./layout-footer-notice.mjs";
import { leftFoldersChecks } from "./layout-left-folders.mjs";
import { marksChecks } from "./layout-marks.mjs";
import { mentionChecks } from "./layout-mentions.mjs";
import { optionChecks } from "./layout-options.mjs";
import { removalChecks } from "./layout-removal.mjs";
import { runLayoutChecks } from "./layout-runner.mjs";
import { speakerChecks } from "./layout-speakers.mjs";
import { toolLineChecks } from "./layout-tool-lines.mjs";
import { unsureChecks } from "./layout-unsure.mjs";
import { workingLineChecks } from "./layout-working-line.mjs";

await runLayoutChecks({
  ...workingLineChecks,
  ...toolLineChecks,
  ...unsureChecks,
  ...speakerChecks,
  ...footerNoticeChecks,
  ...marksChecks,
  ...disclosureChecks,
  ...arrivalChecks,
  ...optionChecks,
  ...titleChecks,
  ...mentionTintChecks,
  ...mentionChecks,
  ...removalChecks,
  ...leftFoldersChecks,
  ...addedHooksChecks,
});
