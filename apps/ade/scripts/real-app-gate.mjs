// What the ADE release gate's real-app check decides from a measurement (ADE performance,
// "Measurement"; pli_27453b6f): ADE 0.22.1 shipped although its long conversation could not
// scroll or take typing, since nothing opened the real app before it was installed. The check
// passes only when both long-conversation scenarios ran in the release shell and found no miss.

/** Each scenario the gate runs, over the scripted core's 100,000-item conversation, with the
 * verdict it reads for it, by the name `measure-verdicts.mjs` gives it. */
const GATE = [
  {
    scenario: "long-conversation-light",
    measure: "Long conversation out of place, light (misses)",
  },
  {
    scenario: "long-conversation-dark",
    measure: "Long conversation out of place, dark (misses)",
  },
];

/** The scenarios the gate runs. */
export const GATE_SCENARIOS = GATE.map(({ scenario }) => scenario);

/**
 * What the check exits with. `covered` says the screen let nothing be measured, so the app was
 * not judged; the installer refuses both, each under its own code.
 */
export const GATE_EXIT = { passed: 0, failed: 1, covered: 3 };

/** The code a scenario reports when its window was covered (`src/platform/measure/covered.ts`). */
const COVERED = "measure_window_covered";

/** What to do about a covered screen, for the check's last lines. */
export const COVERED_HELP =
  "The check's window could not be seen: another window fills the screen, or the display is asleep or locked. " +
  "The app was not judged. Leave part of the screen free and run it again.";

/**
 * What a measurement that ended `covered` comes to, once `screen`, the answer of `windowSeen()`
 * asked right after it, is known. An app that never shows its window reports the same error as one
 * behind another window, so only a screen that covers a window of the check's own is `covered`;
 * any other answer is `failed`, with a line that claims no more than was seen.
 */
export function judgeCovered(screen) {
  if (screen.state === "covered") return { outcome: "covered", line: COVERED_HELP };
  if (screen.state === "seen")
    return {
      outcome: "failed",
      line:
        "The app's window was not seen, but a window opened right after it was. The app may not show its window, " +
        "or the screen was freed in between. Run it again; if this repeats, the app is at fault.",
    };
  return {
    outcome: "failed",
    line: `The app's window was not seen, and whether the app or the screen kept it hidden is unknown: ${screen.why}`,
  };
}

/** Reads one scenario: `passed`, `covered`, or `failed`, with a line for its verdict and its error. */
function judgeScenario({ scenario, measure }, results, verdicts) {
  const verdict = verdicts.find((item) => item?.measure === measure);
  const result = results.find((item) => item?.scenario === scenario);
  const value = verdict?.value ?? null;
  const error = typeof result?.error === "string" ? result.error : "";
  // Each scenario names its misses in one string, such as "log stays at 0 px".
  const problems = typeof result?.problems === "string" ? result.problems : "";
  const lines = [
    value === null
      ? `${measure}: not measured`
      : `${measure}: ${value} (at most ${verdict.budget})`,
    ...[error, problems].filter((text) => text !== "").map((text) => `${scenario}: ${text}`),
  ];
  if (value === null && problems === "" && error.split(":")[0] === COVERED)
    return { outcome: "covered", lines };
  const passed = value !== null && verdict.within === true && error === "" && problems === "";
  return { outcome: passed ? "passed" : "failed", lines };
}

/**
 * Whether `report`, the JSON `measure-webview.mjs` prints, lets the ADE be installed: `outcome`,
 * a key of `GATE_EXIT`, with the lines that say why. A verdict that is missing or has no value
 * never passes, so neither does a scenario that did not run. The outcome is `covered` only when a
 * window nobody saw is all that kept the check from passing; `judgeCovered` then says whose fault.
 */
export function judgeRealApp(report) {
  const verdicts = Array.isArray(report?.verdicts) ? report.verdicts : [];
  const results = Array.isArray(report?.results) ? report.results : [];
  const judged = GATE.map((entry) => judgeScenario(entry, results, verdicts));
  const outcome =
    ["failed", "covered"].find((found) => judged.some((one) => one.outcome === found)) ?? "passed";
  return { outcome, lines: judged.flatMap((one) => one.lines) };
}
