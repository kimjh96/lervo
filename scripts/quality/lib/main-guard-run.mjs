import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readCiTestWorkspace, selectCiTests } from "./ci-test-selection.mjs";
import { decideMainGuard, failedLedgerFiles } from "./main-guard.mjs";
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

function relationTo(git, marker, commit) {
  if (marker === null) return "unrelated";
  if (contains(git, marker.redCommit, commit)) return "contains";
  if (contains(git, commit, marker.redCommit)) return "precedes";
  return "unrelated";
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

function failedJobs(gh, repository, runId, attempt) {
  const { jobs } = JSON.parse(
    gh(["api", `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`]),
  );
  return (jobs ?? []).filter((job) => job.conclusion === "failure").map((job) => job.name);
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
  return Number(/\/pull\/(\d+)$/u.exec(url)?.[1] ?? Number.NaN);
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

export function runMainGuard({ git, gh, repositoryRoot, environment, now, ledgerDirectory }) {
  const {
    GITHUB_REPOSITORY: repository,
    RUN_ID: runId,
    HEAD_SHA: commit,
    CONCLUSION: conclusion,
  } = environment;
  const attempt = Number(environment.RUN_ATTEMPT);
  git(["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  const read = readMainRed(git);
  if (read.status === "unreadable") throw new Error("main_guard_marker_unreadable");
  const marker = read.status === "read" ? read.marker : null;
  const red = (conclusion === "failure" || conclusion === "timed_out") && attempt >= 2;
  const jobs = red ? failedJobs(gh, repository, runId, attempt) : [];
  const files = red ? failedLedgerFiles(ledgers(gh, repository, runId, ledgerDirectory)) : [];
  const decision = decideMainGuard({
    conclusion,
    attempt,
    commit,
    marker,
    now,
    runId: Number(runId),
    failedJobs: jobs,
    failedFiles: files,
    subject: git(["log", "-1", "--format=%s", commit]).stdout.trim(),
    relation: relationTo(git, marker, commit),
    parentPassed:
      red && marker === null
        ? parentPassed(gh, repository, git(["rev-parse", `${commit}^1`]).stdout.trim())
        : false,
  });
  if (decision.action === "rerun")
    gh(["run", "rerun", String(runId), "--repo", repository, "--failed"]);
  if (decision.action === "clear") clear({ git, gh, repository, read, commit });
  if (decision.action === "mark") {
    const next = {
      ...decision.marker,
      selectionMiss: selectionMiss(
        git,
        repositoryRoot,
        decision.marker.redCommit,
        decision.marker.failedFiles,
      ),
    };
    if (decision.revert) {
      next.revertPullRequest = openRevert({
        git,
        gh,
        repository,
        revert: decision.revert,
        runId,
        jobs,
      });
      const note =
        next.revertPullRequest === null
          ? `The main guard could not revert ${commit} cleanly (main_guard_revert_conflict); fix main or revert it by hand.`
          : `The main guard opened #${next.revertPullRequest} to revert it.`;
      gh([
        "pr",
        "comment",
        String(decision.revert.pullRequest),
        "--repo",
        repository,
        "--body",
        `Code quality run ${runId} failed twice on this merge (${commit}): ${jobs.join(", ")}. Main is marked red in \`refs/lervo/main-red\`, so pull requests on it also run the failing tests. ${note}`,
      ]);
    }
    writeMainRed(git, next, read.status === "read" ? read.commit : null);
  }
  return decision.action;
}
