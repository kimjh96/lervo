// What the command that repeats tests on CI says (ADR-1142): while it waits, why it ends without a
// result, and what the repetitions came to. A refusal starts with its code.

export const noTestFileText = "no_test_file: name at least one test file";
export const tooManyFilesText = (files, most) =>
  `too_many_files: ${files} files are named, and one request takes at most ${most}. Split them over several requests.`;
export const notATestFileText = (file) =>
  `not_a_test_file: ${file} is no test file that Vitest runs here. Name one that ends in .test.ts under apps or packages, or in .test.mjs under scripts.`;
export const testFileMissingText = (file) =>
  `test_file_missing: this checkout has no ${file}. Check the path, which starts at the folder you run the command in.`;
export const timesOutOfRangeText = (most) => `times_out_of_range: name 1 to ${most} times`;
export const withinNotANumberText = "within_not_a_number: name minutes";
export const noPushedCommitText = "no_pushed_commit: run `git fetch origin` first";
export const changeTooLargeText = (characters, most) =>
  `change_too_large: ${characters} characters packed, at most ${most}. Push the branch, so that only what differs from it goes along.`;

export const leftOutText = (files) =>
  `not sent, because Git does not track them: ${files.join(", ")}`;

export const loginBudgetText = (calls, until) =>
  `the login of gh has ${calls} calls left until ${until.toISOString()}`;
export const othersRunText = (others) => `${others} other request(s) run or wait`;
export const checksWaitText = (most) => `more than ${most} checks wait for a runner`;
/** `recent` holds the minutes that the newest requests waited, none when that is unknown. */
export const waitingText = (minutes, reason, recent) => {
  const before =
    recent.length === 0
      ? "how long it takes is unknown"
      : `the last ${recent.length} waited ${recent.join(", ")} min`;
  return `waiting for ${minutes} min: ${reason}; ${before}`;
};
export const askedText = (times, files, minutes) =>
  `asked for ${times} repetition(s) of ${files} file(s) after ${minutes} min`;
export const startedText = (url) => `started: ${url}`;

export const notStartedText = (minutes) =>
  `repeat_not_started: no turn in ${minutes} min; nothing ran`;
export const runNotSeenText = "repeat_run_not_seen: GitHub shows no run for the request";
export const resultMissingText = ({ conclusion, url, cause }) =>
  `repeat_result_missing: the run ended as ${conclusion}, see ${url} (${cause})`;
export const noResultText = (cause) => `repeat_no_result: ${cause}`;

export const trialTooLongText = (minutes, most) =>
  `untried_parts_minutes_too_many: ${minutes} minutes are asked for, and CI takes at most ${most}. Name fewer files with --path, or run it on this Mac with --here.`;
export const trialBaseNotPushedText = (commit) =>
  `untried_parts_base_not_pushed: GitHub does not have ${commit}, which the change is compared with. Push it, or run it on this Mac with --here.`;
export const trialAskedText = (minutes, waited) =>
  `asked for a trial of up to ${minutes} min after ${waited} min`;
export const trialNotStartedText = (minutes) =>
  `untried_parts_not_started: no turn on CI in ${minutes} min; nothing was tried. Ask again, or run it on this Mac with --here.`;
export const trialFailedText = (exitCode, tail) =>
  `untried_parts_failed: the trial ended with ${exitCode} on CI.\n${tail}`;
export const trialEndedText = ({ base, system }) =>
  `Tried on ${systemText(system)} in CI. Commit ${base}, with what the checkout changed since.`;

/** Marks a message that went on. */
export const cutText = "[cut]";
export const noTestRanText = "No test of this file ran.";
export const vitestEndedText = (exitCode, tail) => `Vitest ended with ${exitCode}.\n${tail}`;

/** The runner names its system; one that names none, or an empty name, is said as unknown. */
const systemText = (system) => system || "an unknown system";

/**
 * How many repetitions were asked for and came to what; a part that is 0 is left out. It names the
 * system they ran on: repetitions on macOS were once told as proof for a failure of Linux.
 */
export const countsText = ({ base, system, asked, ran, passed, failed, unproven, stopped }) => {
  const nothing = unproven > 0 ? `, ${unproven} proved nothing` : "";
  const rest = asked > ran ? `; ${asked - ran} did not run (${stopped ?? "unknown"})` : "";
  return `${asked} asked, ${ran} ran on ${systemText(system)}: ${passed} passed, ${failed} failed${nothing}${rest}. Commit ${base}.`;
};
export const spansText = ({ shortest, longest, tests }) =>
  `Each took ${shortest} to ${longest} s, with ${tests} test(s) or more.`;
export const repetitionText = (number, outcome, seconds) => `  ${number}: ${outcome}, ${seconds} s`;
/** One reason and the repetitions it came in; `file` and `test` are null when none is known. */
export const reasonText = ({ outcome, file, test, repetitions, ran }) => {
  const what = outcome === "failed" ? "Failed" : "Did not run";
  const where = [file, test].filter((part) => part !== null).join(" > ") || "no test named";
  return `${what} in ${repetitions.length} of ${ran} (${repetitions.join(", ")}): ${where}`;
};
