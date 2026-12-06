import { writeMainRed } from "./main-red-marker.mjs";

/**
 * The main guard's revert (ADR-0725, decision 2; ADR-0741, decision 3): after the marker names a
 * red merge whose parent passed, it opens a pull request that reverts it on current `main`,
 * dispatches that pull request's verification, and comments on the merged pull request. The revert
 * is a pull request, so an agent merges it or closes it.
 */

const BOT = [
  "-c",
  "user.name=github-actions[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
];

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

/**
 * Opens the revert and comments after the marker is written. Each step may fail without undoing
 * the mark; a failure is returned as a closed code, and the run fails visibly after the mark.
 */
export function revertAfterMark({ git, gh, repository, runId, commit, seen, decision, written }) {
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
