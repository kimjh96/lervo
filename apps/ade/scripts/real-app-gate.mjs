// What the ADE release gate's real-app check decides from a measurement (ADE performance,
// "Measurement"; pli_27453b6f): ADE 0.22.1 shipped although its long conversation could not
// scroll or take typing, since nothing opened the real app before it was installed. The check
// passes only when both long-conversation scenarios ran in the release shell and found no miss.

/** The scenarios the gate runs, over the scripted core's 100,000-item conversation. */
export const GATE_SCENARIOS = ["long-conversation-light", "long-conversation-dark"];

/** The measurement's verdicts the gate reads, by the name `measure-verdicts.mjs` gives them. */
const GATE_MEASURES = [
  "Long conversation out of place, light (misses)",
  "Long conversation out of place, dark (misses)",
];

/**
 * Whether `report`, the JSON `measure-webview.mjs` prints, lets the ADE be installed, with one line
 * per verdict. A verdict that is missing or has no value fails, so a scenario that did not run
 * never passes the gate; each scenario's problems are named.
 */
export function judgeRealApp(report) {
  const verdicts = Array.isArray(report?.verdicts) ? report.verdicts : [];
  const results = Array.isArray(report?.results) ? report.results : [];
  const lines = GATE_MEASURES.map((measure) => {
    const verdict = verdicts.find((item) => item?.measure === measure);
    if (verdict === undefined || verdict.value === null)
      return { measure, passed: false, line: `${measure}: not measured` };
    return {
      measure,
      passed: verdict.within === true,
      line: `${measure}: ${verdict.value} (at most ${verdict.budget})`,
    };
  });
  // Each scenario names its misses in one string, such as "log stays at 0 px".
  const problems = results.flatMap((result) =>
    typeof result?.problems === "string" && result.problems !== ""
      ? [`${result.scenario}: ${result.problems}`]
      : [],
  );
  return {
    passed: lines.every((line) => line.passed) && problems.length === 0,
    lines: [...lines.map((line) => line.line), ...problems],
  };
}
