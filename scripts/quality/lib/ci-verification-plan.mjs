import { execFileSync } from "node:child_process";

import { ADE_TESTED_UNITS, adeVerificationRequired } from "./ci-ade-scope.mjs";
import { classifyCiChanges, LANDED_COVERAGE } from "./ci-change-classification.mjs";
import { withoutProven } from "./ci-proof-admission.mjs";
import { planReleaseMetadataVerification } from "./ci-release-metadata.mjs";
import { rerunScope } from "./ci-rerun-scope.mjs";
import { readFileUsers } from "./ci-script-users.mjs";
import {
  TEST_REACH,
  readCiTestWorkspace,
  selectCiTests,
  withFailingFiles,
  withUnits,
} from "./ci-test-selection.mjs";
import { mergesItself } from "./landing-queue.mjs";
import { isProbeRef } from "./main-guard-search.mjs";
import { contains, gitPort, readMainRed } from "./main-red-marker.mjs";

export const CI_VERIFICATION_CONTRACT = "lervo-ci-v1";
/** Why a probe of the main guard runs only what failed on `main`. */
const PROBE_REASON = "main_guard_probe";
const revisionPattern = /^[a-f0-9]{40}$/u;

/**
 * The scope of one run. `passedBase` is the base an earlier attempt of the run passed on, or null
 * (`readPassedBase`); with it the run verifies only what `main` changed since then (ADR-1035).
 * `mainPassedPush` is `readMainPassedPush`'s answer for a push to `main`, or null for any other run:
 * the push verifies everything since that pass, and the full scope without one (ADR-1044).
 * `landedPush` is `readLandedPush`'s answer for such a push, or null: a landed one runs no check again
 * (ADR-1187).
 * `proofs` is the value of `LERVO_CI_TEST_PROOFS`: with `on` the run tests what no older pass proves
 * (ADR-1211).
 */
export function createCiVerificationPlan({
  repositoryRoot,
  event,
  expectedRevision = "",
  passedBase = null,
  mainPassedPush = null,
  landedPush = null,
  proofs = "",
}) {
  const git = (args) =>
    execFileSync("git", args, {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    });
  const revision = git(["rev-parse", "HEAD"]).trim();
  if (!revisionPattern.test(revision) || (expectedRevision && expectedRevision !== revision))
    throw new Error("ci_revision_mismatch");
  const eventName = event.eventName;
  const suppliedBase =
    (event.pull_request?.base?.sha ?? event.before ?? event.inputs?.base_sha) || undefined;
  if (suppliedBase && (!revisionPattern.test(suppliedBase) || suppliedBase === revision))
    throw new Error("ci_base_revision_invalid");
  // A pull request's recorded base can predate main. Its merge commit's first parent is the main
  // it merges into, which ci-current-merge.mjs fixes as the run's tested base, so the scope and
  // release metadata judge only the pull request's own changes there, never what landed on main
  // after the recorded base (pli_73fbf0b7, pli_df560e6c).
  const currentBase =
    eventName === "pull_request"
      ? pullRequestMergeBase(git, revision, event.pull_request?.head?.sha)
      : null;
  let baseRevision = currentBase ?? suppliedBase;
  let ownPaths;
  try {
    if (!revisionPattern.test(baseRevision ?? ""))
      baseRevision = git(["rev-parse", "HEAD^"]).trim();
    git(["cat-file", "-e", `${baseRevision}^{commit}`]);
    if (currentBase === null && suppliedBase && suppliedBase !== baseRevision)
      throw new Error("ci_base_unknown");
    ownPaths = changedPaths(git, baseRevision, revision);
  } catch {
    ownPaths = null;
    baseRevision = currentBase ?? suppliedBase ?? "0".repeat(40);
  }
  const paths = mainPassedPush === null ? ownPaths : pathsSincePass(git, mainPassedPush, revision);
  if (mainPassedPush?.status === "read") baseRevision = mainPassedPush.base;
  const landed = landedPush?.status === "landed";
  const classification = landed
    ? { coverage: LANDED_COVERAGE, reason: "tree_passed_by_landing" }
    : classifyCiChanges(
        paths,
        !["push", "pull_request"].includes(eventName) || landedPush?.forced === true,
      );
  const since = mainSincePass({
    git,
    passedBase,
    base: currentBase,
    head: event.pull_request?.head?.sha,
  });
  const mainPaths = paths === null ? null : since.mainPaths;
  const landingFollows =
    eventName === "pull_request" && verifiedAgain(event.pull_request?.head?.ref);
  // ADR-0725: a pull request runs the tests of what it affects, pending release intent included.
  // The whole suite runs on `main` every six hours (ADR-1187) and on a release candidate itself.
  const { ade, selection: reached } =
    classification.coverage === "full"
      ? planScope({
          repositoryRoot,
          eventName,
          ref: event.ref,
          paths,
          revision,
          mainPaths,
          reach: landingFollows ? TEST_REACH.change : TEST_REACH.dependents,
        })
      : {
          ade: !landed && adeVerificationRequired({ eventName, paths }),
          selection: {
            testSelection: "none",
            testUnits: [],
            testSelectionReason: classification.reason,
          },
        };
  const selection =
    classification.coverage === "full"
      ? withoutProven(reached, {
          proofs,
          eventName,
          headRef: event.pull_request?.head?.ref,
          landedPush,
          paths,
        })
      : reached;
  return {
    schemaVersion: 1,
    verificationContract: CI_VERIFICATION_CONTRACT,
    revision,
    baseRevision,
    commitHead: event.pull_request?.head?.sha ?? revision,
    ...classification,
    releaseMetadata: planReleaseMetadataVerification({
      git,
      revision,
      // Without a readable pass, only the push's own change can say whether it edits the files.
      paths: paths ?? ownPaths,
      pullRequest:
        eventName === "pull_request" && (currentBase ?? suppliedBase) === baseRevision
          ? {
              baseRevision,
              headRevision: event.pull_request?.head?.sha,
              headRef: event.pull_request?.head?.ref,
            }
          : undefined,
    }),
    changedPathCount: paths?.length ?? null,
    // ADR-0800: the ADE jobs run inside the required check whenever the change reaches the ADE.
    ade: String(ade),
    // ADR-1162: the run whose pass reaches `main` installs the packed CLI, pending intent or not.
    distribution: String(
      classification.coverage === "full" &&
        !landingFollows &&
        selection.testSelectionReason !== PROBE_REASON,
    ),
    // ADR-1159: a run that a landing repeats tests its change, and any other run every dependent.
    // ADR-1211: an `unproven` run tests what no older pass proves. ADR-1226: when a landing follows,
    // it leaves that landing what lies outside these units.
    landingFollows: String(landingFollows),
    testSelection: selection.testSelection,
    testUnits: JSON.stringify(selection.testUnits),
    testSelectionReason: selection.testSelectionReason,
    // ADR-1035: the base an earlier attempt passed on, and whether what `main` changed since was
    // read. `testSelectionReason` says whether that narrowed the tests.
    passedBase: passedBase ?? "",
    mainSincePass: since.status,
    // ADR-1187: the landing run whose pass this push takes, or why it verifies itself.
    landedRun: landed ? String(landedPush.run) : "",
    mainRunReason: landed ? "" : (landedPush?.reason ?? ""),
  };
}

function changedPaths(git, from, to) {
  return git(["diff", "--no-renames", "--name-only", "-z", from, to]).split("\0").filter(Boolean);
}

/** What `main` changed since the pass, or null, which selects the full scope, when unknown. */
function pathsSincePass(git, pass, revision) {
  if (pass.status !== "read") return null;
  try {
    return changedPaths(git, pass.base, revision);
  } catch {
    return null;
  }
}

/**
 * The paths `main` changed between the base an earlier attempt passed on and `base`, with why they
 * are null otherwise. The merge `head` makes with each base differs only by those paths while both
 * bases share its merge base; once `main` holds some of the head's own commits, that is not certain.
 */
function mainSincePass({ git, passedBase, base, head }) {
  if (passedBase === null) return { status: "no_earlier_pass", mainPaths: null };
  if (base === null) return { status: "base_unknown", mainPaths: null };
  if (passedBase === base) return { status: "same_base", mainPaths: null };
  try {
    const mergeBase = (left, right) => git(["merge-base", left, right]).trim();
    if (mergeBase(passedBase, base) !== passedBase)
      return { status: "passed_base_not_on_main", mainPaths: null };
    if (mergeBase(passedBase, head) !== mergeBase(base, head))
      return { status: "merge_base_moved", mainPaths: null };
    return { status: "read", mainPaths: changedPaths(git, passedBase, base) };
  } catch {
    return { status: "main_changes_unread", mainPaths: null };
  }
}

/**
 * Whether a landing verifies the head of the pull request from `headRef` again before it reaches
 * `main`. A head that merges itself, or whose branch is unknown, has only this run, and so has a run
 * without a pull request.
 */
function verifiedAgain(headRef) {
  return Boolean(headRef) && !mergesItself(headRef);
}

function full(testSelectionReason) {
  return { testSelection: "full", testUnits: [], testSelectionReason };
}

// A workspace or red marker that cannot be read selects the full suite rather than failing the plan.
function planScope({ repositoryRoot, eventName, ref, paths, revision, mainPaths, reach }) {
  if (eventName === "workflow_dispatch" && isProbeRef(ref)) {
    const probed = failedOnMain(repositoryRoot, revision);
    if (probed !== null) return { ade: false, selection: probed };
  }
  const ownAde = adeVerificationRequired({ eventName, paths });
  let workspace;
  try {
    workspace = readCiTestWorkspace(repositoryRoot);
  } catch {
    return { ade: ownAde, selection: full("workspace_unreadable") };
  }
  const own = selectCiTests({ eventName, paths, workspace, reach });
  const { ade, selection } =
    mainPaths === null
      ? { ade: ownAde, selection: own }
      : rerunScope({
          ownPaths: paths,
          mainPaths,
          own,
          workspace,
          fileUsers: readFileUsers(repositoryRoot),
        });
  const tested = withRedMain(repositoryRoot, revision, selection);
  // ADR-1183: the shards run the ADE's own tests for every run whose ADE jobs run, and only they do.
  return { ade, selection: ade ? withUnits(tested, ADE_TESTED_UNITS) : tested };
}

/**
 * What the main guard's probe of `revision` runs: the test files that failed on the red `main`, as far
 * as the commit has them. Null runs the whole suite, when no file stands for the failure.
 */
function failedOnMain(repositoryRoot, revision) {
  const git = gitPort(repositoryRoot);
  const red = readMainRed(git);
  if (red.status !== "read" || red.marker.selectFull) return null;
  const there = red.marker.failedFiles.filter(
    (file) => git(["cat-file", "-e", `${revision}:${file}`]).status === 0,
  );
  if (there.length === 0) return null;
  return withFailingFiles(
    { testSelection: "affected", testUnits: [], testSelectionReason: PROBE_REASON },
    there,
  );
}

/** ADR-0725, decision 2: a pull request tested on a red `main` also runs what failed there. */
function withRedMain(repositoryRoot, revision, selection) {
  if (selection.testSelection !== "affected") return selection;
  const git = gitPort(repositoryRoot);
  const red = readMainRed(git);
  if (red.status === "none") return selection;
  if (red.status !== "read") return full("main_red_unreadable");
  const onRed = contains(git, red.marker.redCommit, revision);
  if (onRed === null) return full("main_red_unreadable");
  if (!onRed) return selection;
  // A failure outside the tests, or one without failing files, has no files to stand for it.
  if (red.marker.selectFull) return full("main_red_not_tests");
  return withFailingFiles(selection, red.marker.failedFiles);
}

// The first parent of a pull request's two-parent merge commit whose second parent is its head;
// null for any other shape, which keeps the recorded base.
function pullRequestMergeBase(git, revision, headRevision) {
  if (!revisionPattern.test(headRevision ?? "")) return null;
  try {
    const [, first, second, ...rest] = git(["rev-list", "--parents", "-n", "1", revision])
      .trim()
      .split(" ");
    return rest.length === 0 && second === headRevision && revisionPattern.test(first ?? "")
      ? first
      : null;
  } catch {
    return null;
  }
}
