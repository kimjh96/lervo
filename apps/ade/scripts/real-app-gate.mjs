// What the ADE release gate's real-app check decides from a measurement (ADE performance,
// "Measurement"; pli_27453b6f): ADE 0.22.1 shipped although its long conversation could not
// scroll or take typing, since nothing opened the real app before it was installed. The check
// passes only when every scenario below ran in the release shell and stayed within its budget: a
// long conversation in light and in dark, and the memory while the conversation opens (pli_6a41303f)
// and while a long reply grows in it (pli_2e6bc861).
import { GATED_MEASURES } from "./measure-verdicts.mjs";

/** Each scenario the gate runs, over the scripted core's 100,000-item conversation, with the
 * verdicts it reads for it. */
const GATE = [
  { scenario: "long-conversation-light", measures: [GATED_MEASURES.longConversationLight] },
  { scenario: "long-conversation-dark", measures: [GATED_MEASURES.longConversationDark] },
  {
    scenario: "growing-reply",
    measures: [GATED_MEASURES.openingMemory, GATED_MEASURES.growingReply],
  },
];

/** The scenarios the gate runs. */
export const GATE_SCENARIOS = GATE.map(({ scenario }) => scenario);

/** Reads one measure: whether it stayed within its budget, with the line that says so. */
function judgeMeasure(measure, verdicts) {
  const verdict = verdicts.find((item) => item?.measure === measure);
  const value = verdict?.value ?? null;
  return {
    passed: value !== null && verdict.within === true,
    line:
      value === null
        ? `${measure}: not measured`
        : `${measure}: ${value} (at most ${verdict.budget})`,
  };
}

/** Reads one scenario: whether it passed, with a line for each verdict and one for its error. */
function judgeScenario({ scenario, measures }, results, verdicts) {
  const judged = measures.map((measure) => judgeMeasure(measure, verdicts));
  const result = results.find((item) => item?.scenario === scenario);
  // Each scenario names its misses in one string, such as "log stays at 0 px", and why it could
  // not measure in another, such as `measure_window_hidden` for an app that shows no window.
  const said = [result?.error, result?.problems].filter(
    (text) => typeof text === "string" && text !== "",
  );
  return {
    passed: judged.every((one) => one.passed) && said.length === 0,
    lines: [...judged.map((one) => one.line), ...said.map((text) => `${scenario}: ${text}`)],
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
