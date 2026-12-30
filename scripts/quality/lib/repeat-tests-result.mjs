// What the repetitions of a request came to: read from Vitest's own JSON report of each, and written
// for the agent that asked (ADR-1142).

const MESSAGE_CHARACTERS = 2_000;
const cut = (text) =>
  text.length <= MESSAGE_CHARACTERS ? text : `${text.slice(0, MESSAGE_CHARACTERS)}\n[cut]`;

/**
 * One repetition's outcome from its exit code, Vitest's `report` (null when it wrote none) and the
 * end of its output. A repetition passes only when Vitest ended with 0 and names a test that ran.
 */
export function readRepetition({ exitCode, report, tail, seconds }) {
  const files = report?.testResults ?? [];
  const failures = files.flatMap(({ name, status, message, assertionResults }) => {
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
  const ran = files
    .flatMap(({ assertionResults }) => assertionResults)
    .filter(({ status }) => status === "passed" || status === "failed").length;
  if (exitCode === 0 && failures.length === 0 && ran > 0)
    return { outcome: "passed", seconds, tests: ran, failures: [] };
  if (failures.length === 0) {
    const why = exitCode === 0 ? "No test ran." : `Vitest ended with ${exitCode}.`;
    failures.push({ file: null, test: null, message: cut(`${why}\n${tail}`) });
  }
  return { outcome: "failed", seconds, tests: ran, failures };
}

/** The failures of all repetitions, each once with the repetitions it came in, most frequent first. */
export function groupFailures(repetitions) {
  const groups = new Map();
  repetitions.forEach(({ failures }, at) => {
    for (const { file, test, message } of failures) {
      const key = JSON.stringify([file, test]);
      const group = groups.get(key) ?? { file, test, message, repetitions: [] };
      group.repetitions.push(at + 1);
      groups.set(key, group);
    }
  });
  return [...groups.values()].sort((a, b) => b.repetitions.length - a.repetitions.length);
}

/** The result as text. What did not run is said, never counted as passed. */
export function describeResult({ base, asked, repetitions, stopped }) {
  const passed = repetitions.filter(({ outcome }) => outcome === "passed").length;
  const rest = asked - repetitions.length;
  const seconds = repetitions.map((repetition) => repetition.seconds);
  const lines = [
    `${asked} asked, ${repetitions.length} ran: ${passed} passed, ${repetitions.length - passed} failed${rest > 0 ? `; ${rest} did not run (${stopped ?? "unknown"})` : ""}. On ${base}.`,
  ];
  if (seconds.length > 0)
    lines.push(
      `Each took ${Math.min(...seconds)} to ${Math.max(...seconds)} s, with ${Math.min(...repetitions.map(({ tests }) => tests))} test(s) or more.`,
    );
  repetitions.forEach(({ outcome, seconds: took }, at) =>
    lines.push(`  ${at + 1}: ${outcome}, ${took} s`),
  );
  for (const { file, test, message, repetitions: at } of groupFailures(repetitions))
    lines.push(
      "",
      `Failed in ${at.length} of ${repetitions.length} (${at.join(", ")}): ${[file, test].filter((part) => part !== null).join(" > ") || "no test named"}`,
      message,
    );
  return lines.join("\n");
}

/** 0 when every repetition asked for ran and passed, 1 when one failed, 2 when some did not run. */
export function exitCodeOf({ asked, repetitions }) {
  if (repetitions.some(({ outcome }) => outcome === "failed")) return 1;
  return repetitions.length === asked ? 0 : 2;
}
