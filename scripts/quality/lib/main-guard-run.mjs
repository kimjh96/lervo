import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PAGE_SIZE } from "./ci-github-rest.mjs";
import { isMainCheck } from "./ci-main-check.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import {
  PREPARED_CLI_RELEASE_COMMIT,
  RELEASE_PREPARATION_SUBJECTS,
} from "./ci-release-metadata.mjs";
import { PROOFS_DECIDE } from "./ci-proof-admission.mjs";
import { MISSES_ARTIFACT, MISSES_FILE, readMisses } from "./ci-proof-choice-report.mjs";
import { CI_TEST_LEDGER_ARTIFACT_GLOB } from "./ci-test-ledger-artifacts.mjs";
import { CI_TEST_JOB, holdsEveryCiTestShard } from "./ci-test-shard-jobs.mjs";
import { readCiTestWorkspace, selectCiTests } from "./ci-test-selection.mjs";
import {
  classifyFailure,
  decideMainGuard,
  failedLedgerFiles,
  FINAL_ATTEMPT,
} from "./main-guard.mjs";
import { probeBranch, probedEntry } from "./main-guard-search.mjs";
import { revertAfterMark } from "./main-guard-revert.mjs";
import { contains, deleteMainRed, readMainRed, writeMainRed } from "./main-red-marker.mjs";
import { proofsFoundWrong, STOPPED_BY } from "./proof-finding.mjs";
import { stopProofs } from "./proof-stop.mjs";

/**
 * The main guard's effects (ADR-0725, decision 2) for one finished Code quality push run on
 * `main`. It reads the run's failed jobs and ledgers, decides with `decideMainGuard`, and then
 * reruns, marks, reverts, or clears. Every effect is reversible: a rerun only repeats checks, the
 * marker is one ref, and the revert is a pull request that an agent merges or closes.
 */
export function ghPort(cwd) {
  return (args) => {
    const result = spawnSync("gh", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (result.status !== 0)
      throw new Error(`main_guard_gh_failed: gh ${args[0]} ${args[1] ?? ""}`);
    return result.stdout ?? "";
  };
}

/** How the finished commit relates to the marker's first and latest red commits. */
function relations(git, marker, commit) {
  if (marker === null) return { containsRed: false, precedesRed: false, containsLastRed: false };
  return {
    containsRed: contains(git, marker.redCommit, commit) === true,
    precedesRed: contains(git, commit, marker.redCommit) === true,
    containsLastRed: contains(git, marker.lastRedCommit, commit) === true,
  };
}

/** Whether the commit's CLI version has its `v<version>` tag now, after fetching the tags. */
function tagged(git, commit) {
  git(["fetch", "--quiet", "origin", "+refs/tags/v*:refs/tags/v*"]);
  const manifest = git(["show", `${commit}:apps/cli/package.json`]);
  if (manifest.status !== 0) return false;
  const version = JSON.parse(manifest.stdout).version;
  return git(["rev-parse", "--verify", "--quiet", `refs/tags/v${version}^{commit}`]).status === 0;
}

/** Whether the merge brings a release preparation, which the guard never reverts. */
export function carriesRelease(git, commit) {
  const subjects = git(["log", "--format=%an%x00%s", `${commit}^1..${commit}`]).stdout.split("\n");
  return subjects.some(
    (line) =>
      line === PREPARED_CLI_RELEASE_COMMIT ||
      line.endsWith(`\0${RELEASE_PREPARATION_SUBJECTS.ade}`),
  );
}

/** The Code quality checks of `main` among the runs that `query` lists, newest first. */
function mainChecks(gh, repository, query) {
  const path = `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?${query}&per_page=${PAGE_SIZE}`;
  return (JSON.parse(gh(["api", path])).workflow_runs ?? []).filter(isMainCheck);
}

/** The jobs of one attempt of a run. */
function jobsOf(gh, repository, runId, attempt) {
  const path = `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${PAGE_SIZE}`;
  return JSON.parse(gh(["api", path])).jobs ?? [];
}

const succeeded = ({ conclusion }) => conclusion === "success";

/** Whether every test shard passed. GitHub lists the kept jobs of a partial rerun with its own. */
function passedEveryShard(gh, repository, runId, attempt) {
  const passed = jobsOf(gh, repository, runId, attempt).filter(succeeded);
  return holdsEveryCiTestShard(passed.map(({ name }) => name));
}

/**
 * The verdict of `commit`'s newest check on `main`: `passed` with the whole suite, `partial`
 * for a pass without it, such as one a landing gave (ADR-1187), `superseded` (a cancelled push run
 * on `main`, which gives no verdict of its own, ADR-1044), or `other`.
 */
export function pushVerdict(gh, repository, commit) {
  const newest = mainChecks(gh, repository, `head_sha=${commit}`)[0];
  if (newest?.status !== "completed") return "other";
  if (succeeded(newest)) {
    return passedEveryShard(gh, repository, newest.id, newest.run_attempt) ? "passed" : "partial";
  }
  return newest.conclusion === "cancelled" ? "superseded" : "other";
}

/**
 * Whether `commit` has a full pass (ADR-0741, decision 2): its newest push run passed the whole
 * suite. A superseded or partial run is none, and unknown counts as not passed.
 */
export function fullPass(gh, repository, commit) {
  return pushVerdict(gh, repository, commit) === "passed";
}

/** The run attempt's failed jobs, each with the names of its failed steps. */
export function failedJobs(gh, repository, runId, attempt) {
  return jobsOf(gh, repository, runId, attempt)
    .filter((job) => job.conclusion === "failure")
    .map((job) => ({
      name: job.name,
      steps: (job.steps ?? [])
        .filter((step) => step.conclusion === "failure")
        .map((step) => step.name),
    }));
}

/** The run's shard ledgers; a run whose shards never ran has none, and only its jobs are named. */
export function ledgers(gh, repository, runId, directory) {
  try {
    gh([
      "run",
      "download",
      String(runId),
      "--repo",
      repository,
      "--pattern",
      CI_TEST_LEDGER_ARTIFACT_GLOB,
      "--dir",
      directory,
    ]);
  } catch {
    return [];
  }
  const found = [];
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true }))
    if (entry.isFile() && entry.name.endsWith(".json"))
      found.push(JSON.parse(readFileSync(join(entry.parentPath, entry.name), "utf8")));
  return found;
}

/** What the run says of failed tests that a proof stood for, or `null` when it left no such record. */
function missesOf(gh, repository, runId, directory) {
  const place = join(directory, MISSES_ARTIFACT);
  try {
    gh([
      "run",
      "download",
      String(runId),
      "--repo",
      repository,
      "--name",
      MISSES_ARTIFACT,
      "--dir",
      place,
    ]);
    return readMisses(readFileSync(join(place, MISSES_FILE), "utf8"));
  } catch (error) {
    process.stdout.write(
      `main_guard_misses_unread: run ${runId} does not say whether proofs stood for its failed tests. ${error.message}\n`,
    );
    return null;
  }
}

/** Whether the merged pull request's own affected selection would have missed a failing file. */
export function selectionMiss(git, repositoryRoot, commit, files) {
  if (files.length === 0) return null;
  const paths = git(["diff", "--no-renames", "--name-only", "-z", `${commit}^1`, commit])
    .stdout.split("\0")
    .filter(Boolean);
  const selection = selectCiTests({
    eventName: "pull_request",
    paths,
    workspace: readCiTestWorkspace(repositoryRoot),
  });
  if (selection.testSelection === "full") return false;
  return files.some((file) => !selection.testUnits.some((unit) => file.startsWith(`${unit}/`)));
}

function clear({ git, gh, repository, read, commit }) {
  deleteMainRed(git, read.commit);
  // A search still pending has nothing left to find; its probe branch is only a ref.
  const probed = read.marker.search && probedEntry(read.marker.search).commit;
  if (probed) git(["push", "--quiet", "origin", `:refs/heads/${probeBranch(probed)}`]);
  const revert = read.marker.revertPullRequest;
  if (!Number.isSafeInteger(revert)) return;
  const state = JSON.parse(
    gh(["pr", "view", String(revert), "--repo", repository, "--json", "state"]),
  ).state;
  if (state === "OPEN")
    gh([
      "pr",
      "close",
      String(revert),
      "--repo",
      repository,
      "--delete-branch",
      "--comment",
      `Main passed at ${commit}, which contains ${read.marker.redCommit}; the main guard closes this revert.`,
    ]);
}

/** Whether `runId` is still the newest check of `main`. */
function isNewestPush(gh, repository, runId) {
  return String(mainChecks(gh, repository, `branch=${MAIN_BRANCH}`)[0]?.id) === String(runId);
}

/** What the run saw, read once: it does not change between marker write attempts. */
function observe({
  git,
  gh,
  repository,
  runId,
  attempt,
  conclusion,
  commit,
  ledgerDirectory,
  repositoryRoot,
  proofsDecide,
}) {
  const failed = conclusion === "failure" || conclusion === "timed_out";
  const jobs = failed ? failedJobs(gh, repository, runId, attempt) : [];
  const kind = failed ? classifyFailure(jobs) : null;
  const red = failed && attempt >= FINAL_ATTEMPT;
  const files = red ? failedLedgerFiles(ledgers(gh, repository, runId, ledgerDirectory)) : [];
  const testsFailed = red && jobs.some(({ name }) => CI_TEST_JOB.test(name));
  const wrongProofs = testsFailed
    ? proofsFoundWrong({
        misses: missesOf(gh, repository, runId, ledgerDirectory),
        attempt,
        decides: proofsDecide,
        commit,
        run: Number(runId),
      })
    : null;
  return {
    kind,
    wrongProofs,
    proofMissed: wrongProofs?.cause === STOPPED_BY.missed,
    newestPush:
      conclusion === "cancelled" && attempt < FINAL_ATTEMPT
        ? isNewestPush(gh, repository, runId)
        : false,
    failedJobs: jobs.map((job) => job.name),
    failedFiles: files,
    tagged: kind === "release_metadata" ? tagged(git, commit) : false,
    carriesRelease: red ? carriesRelease(git, commit) : false,
    selectionMiss:
      red && kind === "tests" ? selectionMiss(git, repositoryRoot, commit, files) : null,
    parentCommit: red ? git(["rev-parse", `${commit}^1`]).stdout.trim() : null,
    subject: git(["log", "-1", "--format=%s", commit]).stdout.trim(),
  };
}

/** Marker writes lease the marker they read; a lost race reads again and decides again. */
const WRITE_ATTEMPTS = 3;
const MARKER_REJECTED = "main_guard_marker_push_rejected";

/**
 * Writes the stop that an earlier guard left in the marker because it could not, and takes it out
 * there. Returns the finding, or `null` when none was left. Cut off between the two, it does both again.
 */
export function writeOwedStop({ git, now }) {
  for (let write = 1; ; write += 1) {
    const { marker, commit } = readMainRed(git);
    if (marker?.unwrittenStop === undefined) return null;
    const { unwrittenStop: found, ...rest } = marker;
    stopProofs(git, { found, now });
    try {
      writeMainRed(git, rest, commit);
      return found;
    } catch (error) {
      if (error?.message !== MARKER_REJECTED || write >= WRITE_ATTEMPTS) throw error;
    }
  }
}

/** The error of `act`, or `null`. */
function errorOf(act) {
  try {
    act();
    return null;
  } catch (error) {
    return error;
  }
}

export function runMainGuard({ git, gh, repositoryRoot, environment, now, ledgerDirectory }) {
  const {
    GITHUB_REPOSITORY: repository,
    RUN_ID: runId,
    HEAD_SHA: commit,
    CONCLUSION: conclusion,
  } = environment;
  const attempt = Number(environment.RUN_ATTEMPT);
  git(["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  const seen = observe({
    git,
    gh,
    repository,
    runId,
    attempt,
    conclusion,
    commit,
    ledgerDirectory,
    repositoryRoot,
    proofsDecide: environment.LERVO_CI_TEST_PROOFS === PROOFS_DECIDE,
  });
  const owedError = errorOf(() => writeOwedStop({ git, now }));
  // Before the mark, so that a guard cut off between them leaves the stop. When it cannot be written,
  // the mark goes on and keeps it.
  const stopError =
    seen.wrongProofs === null
      ? null
      : errorOf(() => stopProofs(git, { found: seen.wrongProofs, now }));
  for (let write = 1; ; write += 1) {
    const read = readMainRed(git);
    if (read.status === "unreadable") throw new Error("main_guard_marker_unreadable");
    const marker = read.status === "read" ? read.marker : null;
    const passed =
      seen.parentCommit !== null && marker === null
        ? fullPass(gh, repository, seen.parentCommit)
        : false;
    const decision = decideMainGuard({
      ...seen,
      ...relations(git, marker, commit),
      conclusion,
      attempt,
      commit,
      marker,
      now,
      unwrittenStop: stopError === null ? null : seen.wrongProofs,
      runId: Number(runId),
      parentPassed: passed,
      wholePass:
        marker !== null &&
        conclusion === "success" &&
        passedEveryShard(gh, repository, runId, attempt),
    });
    if (decision.action === "rerun" || decision.action === "rerun_all") {
      gh([
        "run",
        "rerun",
        String(runId),
        "--repo",
        repository,
        ...(decision.action === "rerun" ? ["--failed"] : []),
      ]);
    }
    if (decision.action === "clear") {
      // Without its mark nobody would know of the stop any more.
      if (marker.unwrittenStop !== undefined) throw owedError ?? new Error(MARKER_REJECTED);
      try {
        clear({ git, gh, repository, read, commit });
      } catch (error) {
        // Another run changed the marker meanwhile: read it again and decide again.
        if (error?.message !== MARKER_REJECTED || write >= WRITE_ATTEMPTS) throw error;
        continue;
      }
    }
    if (decision.action !== "mark") return { action: decision.action, cause: decision.cause };
    // The marker is written first, so a failed revert or comment can never leave `main` unmarked.
    let written;
    try {
      written = writeMainRed(git, decision.marker, read.status === "read" ? read.commit : null);
    } catch (error) {
      if (error?.message !== MARKER_REJECTED || write >= WRITE_ATTEMPTS) throw error;
      continue;
    }
    const revert = decision.revert
      ? revertAfterMark({ git, gh, repository, runId, commit, seen, decision, written })
      : null;
    // A new break in the tests whose parent has no full pass may lie in a superseded commit below
    // it, which ran no tests (ADR-0741, decision 3); the caller starts that search.
    const search = marker === null && seen.kind === "tests" && !passed ? { commit } : null;
    return {
      action: "mark",
      cause: decision.cause,
      ...(revert === null ? {} : { revert }),
      ...(search === null ? {} : { search }),
      ...(seen.wrongProofs === null ? {} : { wrongProofs: seen.wrongProofs, stopError }),
    };
  }
}
