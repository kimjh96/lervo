import { adeVerificationRequired } from "./ci-ade-scope.mjs";
import { classifyCiChanges } from "./ci-change-classification.mjs";
import { MAIN_TEST_PLACE } from "./ci-main-test-progress.mjs";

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
 * (ADR-0741, decision 1; ADR-0983; ADR-1011; ADR-1024), or everything after its plan but lint
 * (ADR-1037). It skips only for a newer run that checks at least as much: that commit's first-parent
 * change selects the full suite, and runs the distribution checks and the ADE jobs when this run
 * needed them. A skipped commit's code is then tested by that run, or by the one that
 * run skips for in turn under the same rule, so a documentation-only push never leaves code
 * untested.
 *
 * It also needs the one place for `main`'s tests to be spoken for: another run holds it and the head
 * or another newer run checks as much, or it is promised to a newer waiting run. So merges that keep coming never leave
 * `main` without a run that finishes. Any read that fails runs the tests, and a push that may bring
 * a release preparation never skips.
 *
 * `git(args)` runs Git in a checkout of this run's commit and throws when Git fails.
 * `testPlace({ runsTheChecks, headRunsTheChecks })` resolves to a `MAIN_TEST_PLACE` and rejects when GitHub cannot be read;
 * it is asked last, and never by the head.
 */
export async function decideSupersede({
  repository,
  revision,
  commits,
  distributionRequired,
  adeRequired,
  git,
  testPlace,
}) {
  const required = { distribution: distributionRequired, ade: adeRequired };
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
  let gap;
  try {
    gap = missingChecks(git, head, required);
  } catch {
    return run(UNREAD_REASONS.headChanges, head);
  }
  let place;
  try {
    place = await testPlace({
      runsTheChecks: (commit) => missingChecks(git, commit, required) === null,
      headRunsTheChecks: gap === null,
    });
  } catch {
    return run(UNREAD_REASONS.mainRuns, head);
  }
  if (place === MAIN_TEST_PLACE.promised)
    return { superseded: true, reason: "newer_run_takes_the_place", head };
  if (place === MAIN_TEST_PLACE.followed)
    return { superseded: true, reason: "newer_run_runs_the_checks", head };
  if (gap !== null) return run(gap, head);
  if (place !== MAIN_TEST_PLACE.taken) return run("no_other_run_tests", head);
  return { superseded: true, reason: "head_runs_the_checks", head };
}

/** Why the commit's own run checks less than this one, or null when it checks at least as much. */
function missingChecks(git, commit, required) {
  git(["fetch", "--quiet", "--no-tags", "--depth=2", "origin", commit]);
  const paths = git(["diff", "--no-renames", "--name-only", "-z", `${commit}^1`, commit])
    .split("\0")
    .filter(Boolean);
  if (classifyCiChanges(paths).coverage !== "full") return "head_runs_no_tests";
  if (required.ade && !adeVerificationRequired({ eventName: "push", paths }))
    return "head_skips_ade";
  const tree = git(["ls-tree", "--name-only", commit, ".changes/"]).split("\n").filter(Boolean);
  return required.distribution && tree.some((path) => pendingIntent.test(path))
    ? "head_skips_distribution"
    : null;
}

function preparesRelease(commit) {
  const subject = String(commit?.message ?? "").split("\n")[0];
  return (
    (commit?.author?.name === "lervo-release[bot]" && subject === "chore(cli): prepare release") ||
    subject === "chore(ade): prepare release"
  );
}
