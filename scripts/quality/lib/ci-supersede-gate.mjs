import { classifyCiChanges } from "./ci-change-classification.mjs";

const revisionPattern = /^[a-f0-9]{40}$/u;
// GitHub lists at most 2,048 pushed commits, so a longer push may hide a preparation.
const listedCommitLimit = 2048;
// The plan's `.changes/*.yaml` glob: pending release intent skips a push's distribution checks.
const pendingIntent = /^\.changes\/[^./][^/]*\.yaml$/u;

/** The reasons that mean a read failed, so the tests run without an answer. */
export const UNREAD_REASONS = Object.freeze({
  head: "head_unreadable",
  headChanges: "head_changes_unreadable",
  mainRuns: "main_runs_unreadable",
  gate: "gate_failed",
});

/**
 * Whether a full `main` push run skips its tests and distribution checks because `main` moved
 * (ADR-0741, decision 1; ADR-0983). It skips only when the newer head's own run checks at least as much: the
 * head's first-parent change selects the full suite, and runs the distribution checks when this
 * run needed them. A skipped commit's code is then tested by that head, or by the head that skips
 * it in turn under the same rule, so a documentation-only push never leaves code untested. It also
 * skips only while another `main` run carries the tests, so merges that keep coming never leave
 * `main` without a run that finishes. Any read that fails runs the tests, and a push that may bring
 * a release preparation never skips.
 *
 * `git(args)` runs Git in a checkout of this run's commit and throws when Git fails.
 * `testedElsewhere()` resolves to whether another `main` run carries the tests and rejects when
 * GitHub cannot be read; it is asked last, only when the head allows the skip.
 */
export async function decideSupersede({
  repository,
  revision,
  commits,
  distributionRequired,
  git,
  testedElsewhere,
}) {
  const run = (reason, head = null) => ({ superseded: false, reason, head });
  const listed = Array.isArray(commits) ? commits : [];
  if (listed.length >= listedCommitLimit || listed.some(preparesRelease))
    return run("release_preparation_possible");
  let head;
  try {
    head = git([
      "ls-remote",
      "--exit-code",
      `https://github.com/${repository}.git`,
      "refs/heads/main",
    ]).split("\t")[0];
  } catch {
    return run(UNREAD_REASONS.head);
  }
  if (!revisionPattern.test(head ?? "")) return run(UNREAD_REASONS.head);
  if (head === revision) return run("head", head);
  let paths;
  let tree;
  try {
    git(["fetch", "--quiet", "--no-tags", "--depth=2", "origin", head]);
    paths = git(["diff", "--no-renames", "--name-only", "-z", `${head}^1`, head])
      .split("\0")
      .filter(Boolean);
    tree = git(["ls-tree", "--name-only", head, ".changes/"]).split("\n").filter(Boolean);
  } catch {
    return run(UNREAD_REASONS.headChanges, head);
  }
  if (classifyCiChanges(paths).coverage !== "full") return run("head_runs_no_tests", head);
  if (distributionRequired && tree.some((path) => pendingIntent.test(path)))
    return run("head_skips_distribution", head);
  try {
    if (!(await testedElsewhere())) return run("no_other_run_tests", head);
  } catch {
    return run(UNREAD_REASONS.mainRuns, head);
  }
  return { superseded: true, reason: "head_runs_the_checks", head };
}

function preparesRelease(commit) {
  const subject = String(commit?.message ?? "").split("\n")[0];
  return (
    (commit?.author?.name === "lervo-release[bot]" && subject === "chore(cli): prepare release") ||
    subject === "chore(ade): prepare release"
  );
}
