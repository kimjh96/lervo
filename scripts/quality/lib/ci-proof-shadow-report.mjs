// The words of one sweep of the function shadow (ADR-1183, step 3).
import { VERDICT, countFailures } from "./ci-proof-verdict.mjs";

/** What the step is done by; the roadmap has the conditions. */
const GOAL = { days: 7, repaired: 100 };
/** How many comparisons of whole runs a report lists; the state keeps them all. */
const LISTED_WHOLE_RUNS = 4;
/** Where a person settles what the runs leave undecided, from the repository root. */
export const SETTLEMENTS = "scripts/quality/ci-proof-settlements.json";
const DAY_MS = 86_400_000;

const listed = (counts) =>
  Object.entries(counts)
    .toSorted(([, left], [, right]) => right - left)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ") || "none";

/** The entries of the present count: from `countFrom`, or from the first failure. */
export const sinceCountFrom = (entries, countFrom) =>
  entries.filter(({ at }) => countFrom === null || Date.parse(at) >= Date.parse(countFrom));

const failureLine = ({ id, run, failures }, repository) =>
  `- \`${id}\` ([run](https://github.com/${repository}/actions/runs/${run})): ${failures[0]?.test || "the file itself"}`;

const daysOf = (entries, now) => {
  const first = Math.min(...entries.map(({ at }) => Date.parse(at)));
  return entries.length === 0 ? 0 : (now - first) / DAY_MS;
};

const wholeRunLine = ({ from, to, marked, files, markedSeconds, seconds, unrecorded, reasons }) =>
  `- Run ${from} to run ${to}: ${marked} of ${files} files marked to run, ${markedSeconds} of ${seconds} seconds of tests; ${unrecorded} files without a function record. Causes: ${listed(reasons)}.`;

/**
 * `{ summary, markdown }`. The marks of an undecided failure stay out of both: whoever settles it
 * must not have seen them.
 */
export function shadowReport({ state, countFrom, repository, now, notes }) {
  const entries = sinceCountFrom(state.failures, countFrom);
  const judged = entries.filter(({ verdict }) => verdict !== undefined);
  const counts = countFailures(judged);
  const undecided = entries.filter(({ verdict }) => verdict === VERDICT.undecided);
  const days = daysOf(entries, now);
  const { marked, missed, unknown, testEdited } = counts.repaired;
  const unsettled = counts.skippedUnsettled;
  const summary = {
    days: Number(days.toFixed(1)),
    notYetRun: entries.length - judged.length,
    ...counts,
  };
  const markdown = [
    "## Proofs by functions, in shadow",
    "",
    "Nothing here chooses, skips, or judges a test (ADR-1183, step 3).",
    "",
    ...notes.map((note) => `- ${note}`),
    `- Counted ${countFrom === null ? "from the first failure" : `from ${countFrom}`}: ${summary.days} of ${GOAL.days} days.`,
    `- Failures a change repaired: ${marked} of ${GOAL.repaired} marked to run, **${missed.length} missed**, unknown: ${listed(unknown)}. Another ${testEdited} changed the test file itself and are not counted.`,
    `- Failures without a known repair that would have been skipped: **${unsettled.length}**. None is counted as a miss, and a person reads each.`,
    `- Failures of unsteady tests, by mark: ${listed(counts.unsteady)}.`,
    `- All ${counts.failures} judged failures, by verdict: ${listed(counts.verdicts)}. Unknown because: ${listed(counts.unknownVerdicts)}. Not run again yet: ${summary.notYetRun}.`,
    "- Planted faults are counted elsewhere, not here.",
    ...(missed.length === 0 ? [] : ["", "### Missed", "", ...missed.map((id) => `- \`${id}\``)]),
    ...(unsettled.length === 0
      ? []
      : [
          "",
          "### Skipped without a known repair",
          "",
          ...unsettled.map(({ id, why }) => `- \`${id}\`: ${why}`),
        ]),
    ...(undecided.length === 0
      ? []
      : [
          "",
          "### To settle",
          "",
          `Each passed at least once where it had failed. Settle it in \`${SETTLEMENTS}\` from the failure and its repair. Its marks are in \`state.json\`; do not read them before.`,
          "",
          ...undecided.map((entry) => failureLine(entry, repository)),
        ]),
    "",
    "### Between whole runs of `main`",
    "",
    "Every file passed in both runs, so each mark is a false one.",
    "",
    ...(state.wholeRuns.length === 0
      ? ["- No two recorded whole runs yet."]
      : state.wholeRuns.slice(-LISTED_WHOLE_RUNS).map(wholeRunLine)),
    "",
  ].join("\n");
  return { summary, markdown };
}
