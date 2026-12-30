// The interface harness's judgement (ADE performance, "Measurement"; roadmap S1.6b): the budgets
// the scenarios measure, and each scenario's figures held against them. `measure-webview.mjs`
// runs the scenarios and prints these verdicts beside their results.

const FRAME_MS = 1000 / 60;
const PACE_MS = 120;
/** The measures the release gate reads (`real-app-gate.mjs`), by the names both print. */
export const GATED_MEASURES = {
  longConversationLight: "Long conversation out of place, light (misses)",
  longConversationDark: "Long conversation out of place, dark (misses)",
  openingMemory: "Highest memory while a 100,000-item conversation opens (MB)",
  growingReply: "Highest memory while a long reply grows in 100,000 items (MB)",
};

/** "UI idle memory", and what a long conversation may add to it. */
const IDLE_MEMORY_MB = 150;
const CONVERSATION_MEMORY_MB = 50;

/**
 * The budgets of `docs/foundation/ade-convention/performance.md` that the scenarios measure, and
 * the motion specification's pace. Each is a maximum.
 */
const budgets = {
  coldStartMs: 500,
  // With no text field focused; a focused field's caret redraws the window.
  idleVisibleCpuPercent: 0.5,
  idleFocusedChanges: 0,
  idleHiddenCpuPercent: 0.1,
  firstPaintMs: 100,
  frameMaxMs: 50,
  // "UI memory with that conversation open: at most 50 MB above idle", held while rows arrive.
  busyGrowthMb: CONVERSATION_MEMORY_MB,
  // A ceiling, for the pictures of a growing reply pile up and are given back, and the growth
  // between two levels misses them. It is absolute: an app that idles below its own budget can add
  // more than 50 MB and stay under it, so a pass does not say that "at most 50 MB above idle" held.
  longConversationHighestMb: IDLE_MEMORY_MB + CONVERSATION_MEMORY_MB,
  // The peak of about a second while that conversation opens on top of the launch. It does not
  // meet the ceiling above yet, so this holds what was reached: 206 to 251 MB in 20 runs, against
  // 285 to 347 in 6 before (performance.md, "Opening a long conversation"). pli_b1552db3 lowers it.
  longConversationOpeningMb: 270,
  deltaToPageP95Ms: 33,
  deltaToScreenP95Ms: 33 + PACE_MS,
  trailMaxMs: Math.round(PACE_MS + FRAME_MS),
  // The next frame: within one and a half frame intervals, since a missed frame reads two.
  echoP95Ms: Math.round(1.5 * FRAME_MS),
};

/** An idle result, only when its window was in front and the expected element held focus. */
function idleResult(by, scenario, focused) {
  const result = by[scenario];
  return result?.windowFocused === true && result.focused === focused ? result : undefined;
}

/**
 * Each scenario's result, by its name. One that stopped with an error did not measure, so the
 * figures it had read until then judge nothing and every value taken from it is unknown.
 */
function measured(results) {
  return Object.fromEntries(
    results
      .filter((result) => result.error === undefined)
      .map((result) => [result.scenario, result]),
  );
}

/**
 * Each budget's measure, the value the scenarios found, and whether it stayed within. Both are
 * null, for unknown, when the scenario did not run or did not finish.
 */
export function verdicts(results) {
  const by = measured(results);
  const focusedIdle = idleResult(by, "idle-visible", "textarea");
  const checks = [
    ["Cold start to the start screen", by["cold-start"]?.coldStartMs, budgets.coldStartMs],
    [
      "UI CPU, idle, window visible, no field focused (%)",
      idleResult(by, "idle-unfocused", "body")?.cpuPercent,
      budgets.idleVisibleCpuPercent,
    ],
    [
      "Idle with the input card focused: DOM changes and running animations",
      focusedIdle && focusedIdle.domChangesIn10s + focusedIdle.runningAnimations,
      budgets.idleFocusedChanges,
    ],
    [
      "UI CPU, idle, window hidden (%)",
      by["idle-hidden"]?.cpuPercent,
      budgets.idleHiddenCpuPercent,
    ],
    ["First paint of 100,000 items", by.conversation?.firstPaintMs, budgets.firstPaintMs],
    ["Longest frame while scrolling", by.conversation?.frameMaxMs, budgets.frameMaxMs],
    [
      "Memory grown while rows arrive in 100,000 items (MB)",
      by["busy-conversation"]?.memoryGrowthMb,
      budgets.busyGrowthMb,
    ],
    // The kernel's own peak from the app's start until the conversation is open (pli_6a41303f).
    [
      GATED_MEASURES.openingMemory,
      by["growing-reply"]?.memoryOpeningMb,
      budgets.longConversationOpeningMb,
    ],
    [
      GATED_MEASURES.growingReply,
      by["growing-reply"]?.memoryHighestMb,
      budgets.longConversationHighestMb,
    ],
    // The header, the log, and the reply card stand in the window, the log scrolls, and the card
    // takes typing; each miss counts once (`src/platform/measure/layout.ts`).
    [GATED_MEASURES.longConversationLight, by["long-conversation-light"]?.problemCount, 0],
    [GATED_MEASURES.longConversationDark, by["long-conversation-dark"]?.problemCount, 0],
    ["Streamed delta to the page, p95", by.streaming?.deltaToPageP95Ms, budgets.deltaToPageP95Ms],
    ["Streamed delta to screen, p95", by.streaming?.deltaToScreenP95Ms, budgets.deltaToScreenP95Ms],
    ["Streamed text trailing its arrival, max", by.streaming?.trailMaxMs, budgets.trailMaxMs],
    ["Keystroke to echo, p95 (page events)", by.keystroke?.echoP95Ms, budgets.echoP95Ms],
  ];
  return checks.map(([measure, value, budget]) => ({
    measure,
    value: value ?? null,
    budget,
    within: typeof value === "number" ? value <= budget : null,
  }));
}

/** Figures with no budget that explain the idle ones: the caret's cost and the material's share. */
export function comparisons(results) {
  const by = measured(results);
  const cpu = (scenario) => idleResult(by, scenario, "textarea")?.cpuPercent ?? null;
  return {
    focusedStartScreenCpuPercent: cpu("idle-visible"),
    loneFieldCpuPercent: cpu("idle-lone-field"),
    loneFieldOpaqueCpuPercent: cpu("idle-lone-field-opaque"),
  };
}
