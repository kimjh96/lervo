// The scroll check (ADE motion, "Following the stream"). It reads a long room's scroll step by step
// in a headless WebKit on the page of `harness/layout`: a reader who scrolls through earlier and
// later pages sees rows move only by their scroll (`layout-earlier.mjs`), the jump to the latest
// from a window short of the live end lands there (`layout-earlier-jump.mjs`), the jump to the latest
// leaves once the view is live (`layout-jump-leaves.mjs`), no later page that lands moves a row
// they hold (`layout-landings.mjs`), the live end follows the agent's reply
// (`layout-live-end.mjs`), and a reply that streams in place grows only above the reader's middle
// (`layout-held-below.mjs`). It runs apart from `check-layout.mjs`, on its own CI runner, since
// these scenes alone take minutes. `check-layout.mjs` says how to install WebKit.
//
//   node scripts/check-scroll.mjs
import { earlierChecks } from "./layout-earlier.mjs";
import { earlierJumpChecks } from "./layout-earlier-jump.mjs";
import { heldBelowChecks } from "./layout-held-below.mjs";
import { jumpLeavesChecks } from "./layout-jump-leaves.mjs";
import { landingChecks } from "./layout-landings.mjs";
import { liveEndChecks } from "./layout-live-end.mjs";
import { runLayoutChecks } from "./layout-runner.mjs";

await runLayoutChecks({
  ...earlierChecks,
  ...earlierJumpChecks,
  ...jumpLeavesChecks,
  ...landingChecks,
  ...liveEndChecks,
  ...heldBelowChecks,
});
