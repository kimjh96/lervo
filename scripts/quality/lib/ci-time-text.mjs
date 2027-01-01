// What the time watch says (ADR-1224): each finding with its numbers, its commits, and whose change
// came with it.
const NAMED_CAUSES = 8;
/** What no pull request is looked for. */
const NO_PULL_REQUEST = new Set(["runner_wait", "slow_machine"]);

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const minutes = (ms) => `${(ms / 60_000).toFixed(1)} min`;

/** Whether a slow machine can be the cause of a slower job. */
const machineLine = (pace) =>
  pace === null
    ? "No other step of the job tells the speed of its machine, so a slow machine can be the cause."
    : "The speed of its machines is taken out, so a slow machine is not the cause.";

const SAYS = Object.freeze({
  slowed_file: ({ subject, beforeMs, afterMs }) =>
    `Test file ${subject} takes ${seconds(afterMs)}, up from ${seconds(beforeMs)}. The pace of each run is taken out, so a slow machine is not the cause.`,
  slow_new_file: ({ subject, afterMs }) =>
    `New test file ${subject} takes ${seconds(afterMs)} in two runs in a row.`,
  suite: ({ beforeMs, afterMs }) =>
    `All test files together take ${minutes(afterMs)}, up from ${minutes(beforeMs)}. The pace of each run is taken out.`,
  pace: ({ ratio }) =>
    `Every test file takes about ${Math.round((ratio - 1) * 100)}% longer than before. This is the machine, the tools, or a set-up that all tests share; the times do not tell which.`,
  slower_job: ({ subject, beforeMs, afterMs, pace }) =>
    `The job ${subject} takes ${minutes(afterMs)} on landings and main, up from ${minutes(beforeMs)}. ${machineLine(pace)}`,
  slow_machine: ({ subject, beforeMs, afterMs, ratio }) =>
    `The job ${subject} takes ${minutes(afterMs)} on landings and main, up from ${minutes(beforeMs)}, and it stays so. Its other steps take ${ratio.toFixed(2)} times as long too. This is the machine or something that all its steps share, such as a larger repository; the times do not tell which.`,
  runner_wait: ({ afterMs }) =>
    `Jobs of landings and main wait ${minutes(afterMs)} for a runner. This is no slower test: more runs ask for the same runners.`,
});

const share = ({ grownMs }) => (grownMs === undefined ? "" : `, ${seconds(grownMs)} more`);
const causeLine = (cause) =>
  `- #${cause.number} ${cause.branch}: ${cause.why}${share(cause)}. ${cause.title}`;

function causeLines({ kind, causes, unnamedMs }) {
  if (NO_PULL_REQUEST.has(kind)) return [];
  if (causes.length === 0) return ["- Cause unknown: no merged pull request could be tied to it."];
  const left = causes.length - NAMED_CAUSES;
  return [
    ...causes.slice(0, NAMED_CAUSES).map(causeLine),
    ...(left > 0 ? [`- ${left} more pull requests, in the state of the sweep.`] : []),
    ...(unnamedMs > 0
      ? [`- ${seconds(unnamedMs)} more in files that no pull request between changed.`]
      : []),
  ];
}

export function findingText(finding) {
  const { id, at, kind, from, to } = finding;
  const between =
    from === undefined ? [] : [`Between ${from.slice(0, 10)} and ${to.slice(0, 10)}:`];
  return [
    `### ${id}. ci_time_${kind}, seen ${at}`,
    "",
    SAYS[kind](finding),
    ...between,
    "",
    ...causeLines(finding),
  ].join("\n");
}

/** The report of one sweep. `before` is the number of the last finding that was there already. */
export function timeReport(state, before = 0) {
  const added = state.findings.filter(({ id }) => id > before);
  const known = (value, text) => (value === null ? "unknown yet" : text(value));
  const grown = added.length === 0 ? "Nothing new grew." : added.map(findingText).join("\n\n");
  return `${[
    "## Test and check times",
    "",
    `- Whole runs of main compared: ${state.runs.length}`,
    `- All test files together: ${known(state.suite, ({ value }) => `${minutes(value)} at the least since the last step`)}`,
    `- Landings and main runs whose jobs are compared: ${state.samples.length}`,
    ...state.notes.map((note) => `- ${note}`),
    "",
    grown,
  ].join("\n")}\n`;
}
