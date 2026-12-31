import { inOneOrder } from "../../../packages/name-order-contract/src/index.mjs";
import {
  createCiTestWeightProfile,
  readCiTestDurationProfile,
} from "./ci-test-duration-profile.mjs";

/**
 * The measured placement profile that runs on `main` keep in the Actions cache (ADR-0779). The
 * store holds the per-file times of the newest `CI_TEST_PROFILE_WINDOW` main runs. Each such run
 * adds its own and rebuilds the profile from them, and the next run's plan hands that profile to
 * every shard, so a new slow file is placed by its measured time one main run after it lands. The
 * committed `ci-test-durations.json` stays the profile of a run that finds none.
 */
export const CI_TEST_PROFILE_STORE_CONTRACT = "lervo-ci-test-profile-store-v1";
export const CI_TEST_PROFILE_WINDOW = 5;
/** A measured file at least this slow that the committed profile lacks is named in the summary. */
export const CI_TEST_PROFILE_REPORT_MS = 30_000;

const runIdPattern = /^\d+$/u;
const validTime = (value) => Number.isFinite(value) && value >= 0;

/** Reads a stored store as runs with `weights` maps; anything else is not a store. */
export function readCiTestProfileStore(value) {
  if (
    value?.contract !== CI_TEST_PROFILE_STORE_CONTRACT ||
    !Array.isArray(value.runs) ||
    value.runs.length > CI_TEST_PROFILE_WINDOW
  )
    throw new Error("ci_test_profile_store_invalid");
  return value.runs.map((run) => {
    const weights = run?.weights;
    if (
      !runIdPattern.test(run?.runId ?? "") ||
      typeof run.revision !== "string" ||
      typeof run.complete !== "boolean" ||
      typeof weights !== "object" ||
      weights === null ||
      !Object.values(weights).every(validTime)
    )
      throw new Error("ci_test_profile_store_invalid");
    return { ...run, weights: new Map(Object.entries(weights)) };
  });
}

/**
 * Adds one run's measured times to the stored runs and rebuilds the profile from the newest
 * `CI_TEST_PROFILE_WINDOW` of them. Returns the store to keep, the profile, and the files of this
 * run at or above `CI_TEST_PROFILE_REPORT_MS` that the committed profile lacks, slowest first.
 */
export function recordCiTestProfileRun({ runs, run, committed, observedAt }) {
  const kept = [run, ...runs.filter(({ runId }) => runId !== run.runId)]
    .sort((left, right) => Number(right.runId) - Number(left.runId))
    .slice(0, CI_TEST_PROFILE_WINDOW);
  const profile = createCiTestWeightProfile({
    runs: kept,
    current: committed,
    window: kept.length,
    observedAt,
  });
  const unprofiled = [...run.weights]
    .filter(
      ([path, time]) =>
        time >= CI_TEST_PROFILE_REPORT_MS && !Object.hasOwn(committed.weights, path),
    )
    .sort(([leftPath, left], [rightPath, right]) => right - left || inOneOrder(leftPath, rightPath))
    .map(([path, time]) => ({ path, time: Math.round(time) }));
  return {
    store: {
      contract: CI_TEST_PROFILE_STORE_CONTRACT,
      runs: kept.map(({ runId, revision, complete, weights }) => ({
        runId,
        revision,
        complete,
        weights: Object.fromEntries(weights),
      })),
    },
    profile,
    unprofiled,
  };
}

/**
 * Reads the profile a plan hands to the shards. Only a measured version 2 profile with its source
 * runs counts; the sequencer reads it with the same checks as the committed one.
 */
export function readCiTestStoredProfile(value) {
  readCiTestDurationProfile(value);
  if (
    value.schemaVersion !== 2 ||
    !Array.isArray(value.sources) ||
    value.sources.length === 0 ||
    !value.sources.every(({ runId }) => runIdPattern.test(runId ?? ""))
  )
    throw new Error("ci_duration_profile_invalid");
  return value;
}
