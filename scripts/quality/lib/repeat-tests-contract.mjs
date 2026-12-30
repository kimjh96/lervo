// What a request to repeat tests on CI holds, shared by the command that asks and the job that runs
// it (ADR-1142).

/** The workflow that runs a request, by its file name. */
export const REPEAT_WORKFLOW = "repeat-tests.yml";
/** The artifact with the result, and the file in it. */
export const RESULT_ARTIFACT = "repeat-tests-result";
export const RESULT_FILE = "result.json";

export const MAXIMUM_TIMES = 200;
export const MAXIMUM_FILES = 20;
/** The job holds a runner that checks could use, so no new repetition starts, or goes on, after this. */
export const REPEAT_LIMIT_MS = 10 * 60_000;
/** Checks run on Linux; jobs of these other runner kinds do not count as waiting checks. */
export const OTHER_RUNNER_KINDS = ["macos", "windows"];
/** How many of the newest requests a waiting one tells the waits of, and the runs read to find them. */
export const RECENT_REQUESTS = 5;
export const RECENT_RUNS_READ = 30;
/** Calls an hour of the login of `gh` that a waiting request leaves to landings and to other agents. */
export const LOGIN_CALLS_KEPT = 2_000;
/** GitHub takes 65,535 characters for all inputs of a dispatch together. */
export const MAXIMUM_PATCH_CHARACTERS = 60_000;

const TEST_FILE = /^(?:apps|packages)\/[\w./@-]+\.test\.ts$|^scripts\/[\w./@-]+\.test\.mjs$/u;

/** Whether `path` is one test file as the root Vitest configuration names them. */
export const isTestFile = (path) => TEST_FILE.test(path) && !path.split("/").includes("..");

/** Why `files`, of which `exists` tells whether one is there, and `times` cannot be run, or null. */
export function refusalOf({ files, times, exists }) {
  if (files.length === 0) return "no_test_file: name at least one test file";
  if (files.length > MAXIMUM_FILES)
    return `too_many_files: ${files.length}, at most ${MAXIMUM_FILES}`;
  const wrong = files.find((file) => !isTestFile(file));
  if (wrong !== undefined) return `not_a_test_file: ${wrong}`;
  const missing = files.find((file) => !exists(file));
  if (missing !== undefined) return `test_file_missing: ${missing}`;
  if (!Number.isSafeInteger(times) || times < 1 || times > MAXIMUM_TIMES)
    return `times_out_of_range: name 1 to ${MAXIMUM_TIMES} times`;
  return null;
}
