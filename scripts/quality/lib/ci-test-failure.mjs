/**
 * How one failed test is named, so that a later run can tell whether it failed the same way
 * (ADR-1183, step 3): the test's full name and the first line of its error, with what differs on
 * every run taken out. The job's public log shows the same line.
 */
export const MAXIMUM_FAILURES = 32;
const MAXIMUM_ERROR_LENGTH = 200;

/** Temporary paths, identifiers, and numbers differ between two runs of the same failure. */
const CHANGING = [
  [/(?:\/private)?\/(?:tmp|var\/folders|home\/runner\/work\/_temp)\/[^\s'"`)]*/gu, "<temporary>"],
  [/\b(?=[a-f0-9-]*\d)[a-f0-9][a-f0-9-]{7,}\b/giu, "<id>"],
  [/\d+/gu, "<n>"],
];

export function ciTestFailure(test, error) {
  const [line] = String(error?.message ?? "unknown error").split("\n");
  const steady = CHANGING.reduce((text, [pattern, name]) => text.replace(pattern, name), line);
  return { test, error: steady.slice(0, MAXIMUM_ERROR_LENGTH) };
}

/** Whether two runs of a file failed in the same test with the same error. */
export const sameCiTestFailure = (left, right) =>
  left.some(({ test, error }) =>
    right.some((other) => other.test === test && other.error === error),
  );
