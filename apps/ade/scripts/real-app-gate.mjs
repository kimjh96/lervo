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

/** Reads one scenario: whether it passed, with a line for its verdict and one for its error. */
function judgeScenario({ scenario, measure }, results, verdicts) {
  const verdict = verdicts.find((item) => item?.measure === measure);
  const result = results.find((item) => item?.scenario === scenario);
  const value = verdict?.value ?? null;
  // Each scenario names its misses in one string, such as "log stays at 0 px", and why it could
  // not measure in another, such as `measure_window_hidden` for an app that shows no window.
  const said = [result?.error, result?.problems].filter(
    (text) => typeof text === "string" && text !== "",
  );
  return {
    passed: value !== null && verdict.within === true && said.length === 0,
    lines: [
      value === null
        ? `${measure}: not measured`
        : `${measure}: ${value} (at most ${verdict.budget})`,
      ...said.map((text) => `${scenario}: ${text}`),
    ],
  };
}

/**
 * Whether `report`, the JSON `measure-webview.mjs` prints, lets the ADE be installed, with the
 * lines that say why. A verdict that is missing or has no value never passes, so neither does a
 * scenario that did not run.
 */
export function judgeRealApp(report) {
  const verdicts = Array.isArray(report?.verdicts) ? report.verdicts : [];
  const results = Array.isArray(report?.results) ? report.results : [];
  const judged = GATE.map((entry) => judgeScenario(entry, results, verdicts));
  return {
    passed: judged.every((one) => one.passed),
    lines: judged.flatMap((one) => one.lines),
  };
}
