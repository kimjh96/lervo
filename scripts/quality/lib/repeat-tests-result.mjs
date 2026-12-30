// What the repetitions of a request came to: read from Vitest's own JSON report of each, and written
// for the agent that asked (ADR-1142).

const MESSAGE_CHARACTERS = 2_000;
const cut = (text) =>
  text.length <= MESSAGE_CHARACTERS ? text : `${text.slice(0, MESSAGE_CHARACTERS)}\n[cut]`;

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
  const ended = cut(`Vitest ended with ${exitCode}.\n${tail}`);
  const idle = files.filter(
    (file) => !results.some((result) => result.name.endsWith(`/${file}`) && ran(result) > 0),
  );
  if (idle.length > 0) {
    const message = exitCode === 0 ? "No test of this file ran." : ended;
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
export function describeResult({ base, asked, repetitions, stopped }) {
  const count = (named) => repetitions.filter(({ outcome }) => outcome === named).length;
  const unproven = count("unproven");
  const rest = asked - repetitions.length;
  const seconds = repetitions.map((repetition) => repetition.seconds);
  const lines = [
    `${asked} asked, ${repetitions.length} ran: ${count("passed")} passed, ${count("failed")} failed${unproven > 0 ? `, ${unproven} proved nothing` : ""}${rest > 0 ? `; ${rest} did not run (${stopped ?? "unknown"})` : ""}. On ${base}.`,
  ];
  if (seconds.length > 0)
    lines.push(
      `Each took ${Math.min(...seconds)} to ${Math.max(...seconds)} s, with ${Math.min(...repetitions.map(({ tests }) => tests))} test(s) or more.`,
    );
  repetitions.forEach(({ outcome, seconds: took }, at) =>
    lines.push(`  ${at + 1}: ${outcome}, ${took} s`),
  );
  for (const { outcome, file, test, message, repetitions: at } of groupReasons(repetitions))
    lines.push(
      "",
      `${outcome === "failed" ? "Failed" : "Did not run"} in ${at.length} of ${repetitions.length} (${at.join(", ")}): ${[file, test].filter((part) => part !== null).join(" > ") || "no test named"}`,
      message,
    );
  return lines.join("\n");
}

/** 0 when every repetition asked for passed, 1 when one failed, and 2 when some proved nothing. */
export function exitCodeOf({ asked, repetitions }) {
  if (repetitions.some(({ outcome }) => outcome === "failed")) return 1;
  const passed = repetitions.filter(({ outcome }) => outcome === "passed").length;
  return passed === asked ? 0 : 2;
}
