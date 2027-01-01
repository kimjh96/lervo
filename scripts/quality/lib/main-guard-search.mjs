/**
 * ADR-0741, decision 3: the main guard's search for the red merge among superseded commits.
 *
 * When `main`'s head fails twice and its parent has no full pass, the commits between the head and
 * the newest first-parent commit with a full pass ran no tests: a newer push superseded them. The
 * marker records them in `search.pending`, oldest first, and the guard probes one at a time with a
 * dispatched Code quality run on `lervo/main-guard/probe-<sha12>`. Each probe halves what is left
 * (ADR-1187): a pass clears the commits below it, and a failure the ones above it. The marker's leased writes make
 * exactly one guard take each step. This module decides; `main-guard-search-run.mjs` acts.
 */

import { CI_TEST_SHARD_JOB as TEST_JOB } from "./ci-test-shard-jobs.mjs";

const COMMIT = /^[0-9a-f]{40}$/u;
export const PROBE_BRANCH_PREFIX = "lervo/main-guard/probe-";
/** A probe that has not finished this long after its dispatch ends the search unattributed. */
export const PROBE_LIMIT_MS = 90 * 60 * 1000;
/** At most this many superseded commits are searched; a longer stretch is not attributed. */
export const MAXIMUM_PENDING = 32;
const CONSEQUENT_JOBS = new Set(["CI verification (lervo-ci-v1)", "Test reuse shadow"]);

export function probeBranch(commit) {
  return `${PROBE_BRANCH_PREFIX}${commit.slice(0, 12)}`;
}

/** Whether a run on `ref` is the guard's own probe. */
export const isProbeRef = (ref) =>
  String(ref ?? "").startsWith(`refs/heads/${PROBE_BRANCH_PREFIX}`);

const runIdentity = (value) =>
  Number.isSafeInteger(value?.runId) && Number.isSafeInteger(value?.runAttempt);

function validEntry(entry) {
  return (
    COMMIT.test(entry?.commit ?? "") &&
    (entry.runId === null || Number.isSafeInteger(entry.runId)) &&
    (entry.dispatchedAt === null || !Number.isNaN(Date.parse(entry.dispatchedAt ?? ""))) &&
    Array.isArray(entry.failures) &&
    entry.failures.every(runIdentity)
  );
}

const validRed = (red) => COMMIT.test(red?.commit ?? "") && runIdentity(red);

/** The pending commit whose probe goes on: the search dispatches one at a time. */
export const probedEntry = (search) => search.pending.find(({ dispatchedAt }) => dispatchedAt);

/** Whether a marker's `search` is absent or one this guard wrote. */
export function validSearch(search) {
  if (search === undefined || search === null) return true;
  return (
    Array.isArray(search.pending) &&
    search.pending.length > 0 &&
    search.pending.length <= MAXIMUM_PENDING &&
    search.pending.every(validEntry) &&
    probedEntry(search) !== undefined &&
    (search.red === undefined || validRed(search.red)) &&
    Array.isArray(search.passed) &&
    search.passed.every((commit) => COMMIT.test(commit))
  );
}

/** A new dispatch of `commit`: a new dispatch time and no run yet. */
function dispatched(commit, failures, now) {
  return { commit, runId: null, dispatchedAt: now.toISOString(), failures };
}

/** A pending commit not dispatched yet; its dispatch time is set when it is claimed. */
function waiting(commit) {
  return { commit, runId: null, dispatchedAt: null, failures: [] };
}

/** `commits`, oldest first, with the one dispatched whose probe leaves the fewest whatever it says. */
function halved(commits, now) {
  // The commit above them is red, so `commits.length + 1` may be the first red one.
  const middle = Math.floor((commits.length + 1) / 2) - 1;
  return commits.map((commit, index) =>
    index === middle ? dispatched(commit, [], now) : waiting(commit),
  );
}

/**
 * The search to record with a new red head, or null when there is nothing to search. `stretch` is
 * the first-parent commits below the head, newest first, each with its newest push run's verdict:
 * `passed` for the whole suite, `superseded`, `partial` for a pass without the whole suite, or
 * `other` (failed, running, or missing). The search covers the superseded and partial commits above
 * the newest whole pass; any other verdict among them speaks for itself, so no search starts.
 */
export function startSearch(stretch, now) {
  const pending = [];
  for (const { commit, verdict } of stretch) {
    if (verdict === "passed")
      return pending.length === 0
        ? null
        : {
            pending: halved(pending.reverse(), now),
            passed: [commit],
          };
    if (!["superseded", "partial"].includes(verdict) || pending.length >= MAXIMUM_PENDING)
      return null;
    pending.push(commit);
  }
  return null;
}

/** Whether a failed probe's jobs are all test shards, so a failing commit can be named. */
export function probeFailedInTests(jobs) {
  const failed = jobs.filter((job) => !CONSEQUENT_JOBS.has(job.name));
  return failed.length > 0 && failed.every((job) => TEST_JOB.test(job.name));
}

/**
 * The next step of the search, from the marker and the head entry's probe run.
 *
 * `probe` is null while the head entry's dispatch has no run listed yet, `{ unreadable: true }` when
 * its recorded run cannot be read or is not its probe, or `{ runId, attempt, status, conclusion,
 * inTests }`. Actions:
 * - `none`: no search, the probe still runs within its limit, or its failure is already counted;
 * - `fill`: record the run of the head entry's dispatch;
 * - `claim`: record the next dispatch (`dispatch` names its commit) and remove the entries the probe
 *   settled; `search.red` keeps the oldest commit a probe failed, with that run;
 * - `name`: `commit` is the red commit, and what failed passed on its first parent: the search's base
 *   or a probe. `probe` is the failed probe run, or null when every pending commit passed and the red
 *   head itself is named;
 * - `unattributed`: end the search without naming a commit.
 */
export function decideSearch({ marker, probe, now }) {
  const search = marker?.search;
  if (!search) return { action: "none" };
  const head = probedEntry(search);
  const at = search.pending.indexOf(head);
  const commitsOf = (entries) => entries.map(({ commit }) => commit);
  const elapsed = now.getTime() - Date.parse(head.dispatchedAt);
  const counted = (run) =>
    head.failures.some(
      (failure) => failure.runId === run.runId && failure.runAttempt === run.attempt,
    );
  if (probe?.unreadable) return { action: "unattributed" };
  if (
    probe !== null &&
    head.runId === null &&
    !head.failures.some((failure) => failure.runId === probe.runId)
  )
    return { action: "fill", search: replaceHead(search, { ...head, runId: probe.runId }) };
  const finished = probe !== null && head.runId === probe.runId && probe.status === "completed";
  if (!finished) return elapsed > PROBE_LIMIT_MS ? { action: "unattributed" } : { action: "none" };
  if (probe.conclusion === "success") {
    const passed = [...search.passed, head.commit];
    const above = search.pending.slice(at + 1);
    if (above.length > 0) return claim({ ...search, passed }, commitsOf(above), now);
    if (search.red) {
      const { commit, runId, runAttempt } = search.red;
      return { action: "name", commit, probe: { runId, attempt: runAttempt } };
    }
    // Every pending commit passed, so the red head itself broke `main`, on a passing parent.
    return { action: "name", commit: marker.redCommit, probe: null };
  }
  if ((probe.conclusion === "failure" || probe.conclusion === "timed_out") && probe.inTests) {
    if (counted(probe)) return { action: "none" };
    if (head.failures.length === 0)
      return {
        action: "claim",
        dispatch: head.commit,
        search: replaceHead(
          search,
          dispatched(head.commit, [{ runId: probe.runId, runAttempt: probe.attempt }], now),
        ),
      };
    const below = search.pending.slice(0, at);
    if (below.length === 0) return { action: "name", commit: head.commit, probe };
    const red = { commit: head.commit, runId: probe.runId, runAttempt: probe.attempt };
    return claim({ ...search, red }, commitsOf(below), now);
  }
  // Cancelled, never started, or failed outside the tests: no commit can be named.
  return { action: "unattributed" };
}

/** The claim of the next probe among `commits`, oldest first. */
function claim(search, commits, now) {
  const next = { ...search, pending: halved(commits, now) };
  return { action: "claim", dispatch: probedEntry(next).commit, search: next };
}

/** The search with `head` in the place of its commit's entry. */
function replaceHead(search, head) {
  const pending = search.pending.map((entry) => (entry.commit === head.commit ? head : entry));
  return { ...search, pending };
}

/** The marker after the search ended without naming a commit. */
export function unattributed(marker, now) {
  const { search: _search, ...rest } = marker;
  return { ...rest, selectFull: true, cause: "unattributed", at: now.toISOString() };
}

/**
 * The marker after the search named `commit` red (ADR-0741, decision 3). Only the marker moves to
 * it; its revert opens as for a new break on a passing parent, the one condition lifted being that
 * no marker existed: a merge that brings a release preparation, or that is no pull request merge,
 * is never reverted. `failures` are the marker's failing jobs and files with the probe's merged.
 */
export function nameRed(
  marker,
  { commit, pullRequest, carriesRelease, failures, run, cause, now },
) {
  const { search: _search, ...rest } = marker;
  const named = {
    ...rest,
    redCommit: commit,
    ...failures,
    selectFull: rest.selectFull || failures.failedFiles.length === 0,
    ...(run === null ? {} : { run: run.runId, attempt: run.attempt }),
    pullRequest,
    revertPullRequest: rest.revertPullRequest ?? null,
    cause,
    at: now.toISOString(),
  };
  const revertable = pullRequest !== null && !carriesRelease && named.revertPullRequest === null;
  return { marker: named, revert: revertable ? { pullRequest, commit } : null };
}
