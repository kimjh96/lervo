// What the repetitions of a request came to: read from Vitest's own JSON report of each, and written
// for the agent that asked in the words of `repeat-tests-text.mjs` (ADR-1142).
import {
  countsText,
  cutText,
  noTestRanText,
  reasonText,
  repetitionText,
  spansText,
  vitestEndedText,
} from "./repeat-tests-text.mjs";

const MESSAGE_CHARACTERS = 2_000;
const cut = (text) =>
  text.length <= MESSAGE_CHARACTERS ? text : `${text.slice(0, MESSAGE_CHARACTERS)}\n${cutText}`;

const ran = ({ assertionResults }) =>
  assertionResults.filter(({ status }) => status === "passed" || status === "failed").length;

/**
 * One repetition's outcome from the test `files` asked for, Vitest's exit code and `report` (null
 * when it wrote none), and the end of its output: `passed` only when Vitest ended with 0 and each
 * file ran a test, `failed` when a test or a file failed, and `unproven` when nothing failed and some
 * file ran no test. `reasons` says what failed, or what did not run.
 */
export function readRepetition({ files, exitCode, report, tail, seconds }) {
  const results = report?.testResults ?? [];
  const reasons = results.flatMap(({ name, status, message, assertionResults }) => {
    const failed = assertionResults
      .filter((test) => test.status === "failed")
      .map((test) => ({
        file: name,
        test: test.fullName,
        message: cut(test.failureMessages.join("\n")),
      }));
    if (failed.length > 0 || status !== "failed") return failed;
    return [{ file: name, test: null, message: cut(message ?? "") }];
  });
  const tests = results.reduce((sum, result) => sum + ran(result), 0);
  if (reasons.length > 0) return { outcome: "failed", seconds, tests, reasons };
  const ended = cut(vitestEndedText(exitCode, tail));
  const idle = files.filter(
    (file) => !results.some((result) => result.name.endsWith(`/${file}`) && ran(result) > 0),
  );
  if (idle.length > 0) {
    const message = exitCode === 0 ? noTestRanText : ended;
    const unproven = idle.map((file) => ({ file, test: null, message }));
    return { outcome: "unproven", seconds, tests, reasons: unproven };
  }
  if (exitCode === 0) return { outcome: "passed", seconds, tests, reasons };
  return {
    outcome: "failed",
    seconds,
    tests,
    reasons: [{ file: null, test: null, message: ended }],
  };
}

/** The reasons of all repetitions, each once with the repetitions it came in, most frequent first. */
export function groupReasons(repetitions) {
  const groups = new Map();
  repetitions.forEach(({ outcome, reasons }, at) => {
    for (const { file, test, message } of reasons) {
      const key = JSON.stringify([outcome, file, test]);
      const group = groups.get(key) ?? { outcome, file, test, message, repetitions: [] };
      group.repetitions.push(at + 1);
      groups.set(key, group);
    }
  });
  return [...groups.values()].sort((a, b) => b.repetitions.length - a.repetitions.length);
}

/** The result as text. What did not run is said, never counted as passed. */
export function describeResult({ base, system, asked, repetitions, stopped }) {
  const count = (named) => repetitions.filter(({ outcome }) => outcome === named).length;
  const ran = repetitions.length;
  const seconds = repetitions.map((repetition) => repetition.seconds);
  const lines = [
    countsText({
      base,
      system,
      asked,
      ran,
      passed: count("passed"),
      failed: count("failed"),
      unproven: count("unproven"),
      stopped,
    }),
  ];
  if (seconds.length > 0)
    lines.push(
      spansText({
        shortest: Math.min(...seconds),
        longest: Math.max(...seconds),
        tests: Math.min(...repetitions.map(({ tests }) => tests)),
      }),
    );
  repetitions.forEach(({ outcome, seconds: took }, at) =>
    lines.push(repetitionText(at + 1, outcome, took)),
  );
  for (const { message, ...reason } of groupReasons(repetitions))
    lines.push("", reasonText({ ...reason, ran }), message);
  return lines.join("\n");
}

/** 0 when every repetition asked for passed, 1 when one failed, and 2 when some proved nothing. */
export function exitCodeOf({ asked, repetitions }) {
  if (repetitions.some(({ outcome }) => outcome === "failed")) return 1;
  const passed = repetitions.filter(({ outcome }) => outcome === "passed").length;
  return passed === asked ? 0 : 2;
}
