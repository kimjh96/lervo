import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readCiTestWorkspace, selectCiTests } from "./ci-test-selection.mjs";
import { classifyFailure, decideMainGuard, failedLedgerFiles } from "./main-guard.mjs";
import { dispatchGuard } from "./main-guard-dispatch.mjs";
import { contains, deleteMainRed, readMainRed, writeMainRed } from "./main-red-marker.mjs";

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

const BOT = [
  "-c",
  "user.name=github-actions[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
];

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
function carriesRelease(git, commit) {
  const subjects = git(["log", "--format=%an%x00%s", `${commit}^1..${commit}`]).stdout.split("\n");
  return subjects.some(
    (line) =>
      line === "lervo-release[bot]\0chore(cli): prepare release" ||
      line.endsWith("\0chore(ade): prepare release"),
  );
}

/** Whether the first parent's own Code quality push run passed; unknown counts as not passed. */
function parentPassed(gh, repository, commit) {
  const runs = JSON.parse(
    gh([
      "api",
      `repos/${repository}/actions/workflows/code-quality.yml/runs?head_sha=${commit}&event=push&per_page=5`,
    ]),
  ).workflow_runs;
  const newest = runs?.[0];
  return newest?.status === "completed" && newest.conclusion === "success";
}

/** The run attempt's failed jobs, each with the names of its failed steps. */
function failedJobs(gh, repository, runId, attempt) {
  const { jobs } = JSON.parse(
    gh(["api", `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`]),
  );
  return (jobs ?? [])
    .filter((job) => job.conclusion === "failure")
    .map((job) => ({
      name: job.name,
      steps: (job.steps ?? [])
        .filter((step) => step.conclusion === "failure")
        .map((step) => step.name),
    }));
}

/** The run's shard ledgers; a run whose shards never ran has none, and only its jobs are named. */
function ledgers(gh, repository, runId, directory) {
  try {
    gh([
      "run",
      "download",
      String(runId),
      "--repo",
      repository,
      "--pattern",
      "lervo-ci-test-ledger-*",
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

/** Whether the merged pull request's own affected selection would have missed a failing file. */
function selectionMiss(git, repositoryRoot, commit, files) {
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

/** Opens the revert of `commit` on current `main`; null when it conflicts. */
function openRevert({ git, gh, repository, revert, runId, jobs }) {
  const branch = `lervo/main-guard/revert-${revert.commit.slice(0, 12)}`;
  git(["switch", "--quiet", "-C", branch, "refs/remotes/origin/main"]);
  if (git([...BOT, "revert", "--no-edit", "-m", "1", "--no-commit", revert.commit]).status !== 0) {
    git(["revert", "--abort"]);
    return null;
  }
  const title = `revert: undo #${revert.pullRequest}, which turned main red`;
  const body = `This reverts merge ${revert.commit}. Code quality run ${runId} failed on it twice: ${jobs.join(", ")}.`;
  if (git([...BOT, "commit", "--quiet", "-m", title, "-m", body]).status !== 0)
    throw new Error("main_guard_revert_unwritable");
  const head = git(["rev-parse", "HEAD"]).stdout.trim();
  if (git(["push", "--quiet", "--force", "origin", `HEAD:refs/heads/${branch}`]).status !== 0)
    throw new Error("main_guard_revert_push_rejected");
  const url = gh([
    "pr",
    "create",
    "--repo",
    repository,
    "--base",
    "main",
    "--head",
    branch,
    "--title",
    title,
    "--body",
    `## Summary\n\n${body}\n\nThe main guard opened this pull request (ADR-0725). Merge it once its verification passes, or close it when a fix lands first; a passing main check closes it.\n`,
  ]).trim();
  const pullRequest = Number(/\/pull\/(\d+)$/u.exec(url)?.[1] ?? Number.NaN);
  return { pullRequest, branch, head };
}

/** Dispatches the revert's full verification, which posts the aggregate status on its head. */
function verifyRevert({ git, gh, repository, opened }) {
  const { branch, head } = opened;
  gh([
    "workflow",
    "run",
    "code-quality.yml",
    "--repo",
    repository,
    "--ref",
    branch,
    "-f",
    `expected_sha=${head}`,
    "-f",
    `base_sha=${git(["rev-parse", "refs/remotes/origin/main"]).stdout.trim()}`,
  ]);
}

function clear({ git, gh, repository, read, commit }) {
  deleteMainRed(git, read.commit);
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

function comment({ gh, repository, revert, runId, commit, jobs, revertPullRequest }) {
  const note =
    revertPullRequest === null
      ? `The main guard could not revert ${commit} cleanly (main_guard_revert_conflict); fix main or revert it by hand.`
      : `The main guard opened #${revertPullRequest} to revert it.`;
  gh([
    "pr",
    "comment",
    String(revert.pullRequest),
    "--repo",
    repository,
    "--body",
    `Code quality run ${runId} failed twice on this merge (${commit}): ${jobs.join(", ")}. Main is marked red in \`refs/lervo/main-red\`, so pull requests on it also run the failing tests, or the full suite. ${note}`,
  ]);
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
}) {
  const failed = conclusion === "failure" || conclusion === "timed_out";
  const jobs = failed ? failedJobs(gh, repository, runId, attempt) : [];
  const kind = failed ? classifyFailure(jobs) : null;
  const red = failed && attempt >= 2;
  const files = red ? failedLedgerFiles(ledgers(gh, repository, runId, ledgerDirectory)) : [];
  return {
    kind,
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
  });
  for (let write = 1; ; write += 1) {
    const read = readMainRed(git);
    if (read.status === "unreadable") throw new Error("main_guard_marker_unreadable");
    const marker = read.status === "read" ? read.marker : null;
    const decision = decideMainGuard({
      ...seen,
      ...relations(git, marker, commit),
      conclusion,
      attempt,
      commit,
      marker,
      now,
      runId: Number(runId),
      parentPassed:
        seen.parentCommit !== null && marker === null
          ? parentPassed(gh, repository, seen.parentCommit)
          : false,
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
      dispatchGuard(gh, repository, runId);
    }
    if (decision.action === "clear") {
      try {
        clear({ git, gh, repository, read, commit });
      } catch (error) {
        // Another run changed the marker meanwhile: read it again and decide again.
        if (error?.message !== "main_guard_marker_push_rejected" || write >= WRITE_ATTEMPTS)
          throw error;
        continue;
      }
    }
    if (decision.action !== "mark") return { action: decision.action, cause: decision.cause };
    // The marker is written first, so a failed revert or comment can never leave `main` unmarked.
    let written;
    try {
      written = writeMainRed(git, decision.marker, read.status === "read" ? read.commit : null);
    } catch (error) {
      if (error?.message !== "main_guard_marker_push_rejected" || write >= WRITE_ATTEMPTS)
        throw error;
      continue;
    }
    const revert = decision.revert
      ? revertAfterMark({ git, gh, repository, runId, commit, seen, decision, written })
      : null;
    return { action: "mark", cause: decision.cause, ...(revert === null ? {} : { revert }) };
  }
}

/**
 * Opens the revert and comments after the marker is written. Each step may fail without undoing
 * the mark; a failure is returned as a closed code, and the run fails visibly after the mark.
 */
function revertAfterMark({ git, gh, repository, runId, commit, seen, decision, written }) {
  const revert = decision.revert;
  const jobs = seen.failedJobs;
  let opened;
  try {
    opened = openRevert({ git, gh, repository, revert, runId, jobs });
  } catch {
    return "main_guard_revert_failed";
  }
  const revertPullRequest = opened === null ? null : opened.pullRequest;
  // The number is recorded the moment the pull request exists, so a later step that fails never
  // leaves a revert that no passing commit would close.
  if (opened !== null) {
    try {
      writeMainRed(git, { ...decision.marker, revertPullRequest }, written);
    } catch {
      return "main_guard_revert_unrecorded";
    }
  }
  const failures = [];
  if (opened !== null) {
    try {
      verifyRevert({ git, gh, repository, opened });
    } catch {
      failures.push("main_guard_revert_unverified");
    }
  }
  try {
    comment({ gh, repository, revert, runId, commit, jobs, revertPullRequest });
  } catch {
    failures.push("main_guard_comment_failed");
  }
  if (failures.length > 0) return failures[0];
  return opened === null ? "main_guard_revert_conflict" : "opened";
}
