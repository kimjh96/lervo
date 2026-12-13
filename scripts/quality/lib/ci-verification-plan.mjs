import { execFileSync } from "node:child_process";

import { adeVerificationRequired } from "./ci-ade-scope.mjs";
import { classifyCiChanges } from "./ci-change-classification.mjs";
import { planReleaseMetadataVerification } from "./ci-release-metadata.mjs";
import { readCiTestWorkspace, selectCiTests } from "./ci-test-selection.mjs";
import { contains, gitPort, readMainRed } from "./main-red-marker.mjs";

export const CI_VERIFICATION_CONTRACT = "lervo-ci-v1";
const revisionPattern = /^[a-f0-9]{40}$/u;

export function createCiVerificationPlan({ repositoryRoot, event, expectedRevision = "" }) {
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
  let paths;
  try {
    if (!revisionPattern.test(baseRevision ?? ""))
      baseRevision = git(["rev-parse", "HEAD^"]).trim();
    git(["cat-file", "-e", `${baseRevision}^{commit}`]);
    if (currentBase === null && suppliedBase && suppliedBase !== baseRevision)
      throw new Error("ci_base_unknown");
    paths = git(["diff", "--no-renames", "--name-only", "-z", baseRevision, revision])
      .split("\0")
      .filter(Boolean);
  } catch {
    paths = null;
    baseRevision = currentBase ?? suppliedBase ?? "0".repeat(40);
  }
  const classification = classifyCiChanges(paths, !["push", "pull_request"].includes(eventName));
  // ADR-0725: a pull request runs the tests of what it affects, pending release intent included;
  // its merge's main check runs the full suite before release preparation admits it.
  const selection =
    classification.coverage === "full"
      ? planTestSelection(repositoryRoot, eventName, paths, revision)
      : { testSelection: "none", testUnits: [], testSelectionReason: classification.reason };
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
      paths,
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
    ade: String(adeVerificationRequired({ eventName, paths })),
    testSelection: selection.testSelection,
    testUnits: JSON.stringify(selection.testUnits),
    testSelectionReason: selection.testSelectionReason,
  };
}

// A workspace or red marker that cannot be read selects the full suite rather than failing the plan.
function planTestSelection(repositoryRoot, eventName, paths, revision) {
  const full = (testSelectionReason) => ({
    testSelection: "full",
    testUnits: [],
    testSelectionReason,
  });
  let workspace;
  try {
    workspace = readCiTestWorkspace(repositoryRoot);
  } catch {
    return full("workspace_unreadable");
  }
  const selection = selectCiTests({ eventName, paths, workspace });
  if (selection.testSelection !== "affected") return selection;
  // ADR-0725, decision 2: a pull request tested on a red `main` also runs what failed there.
  const git = gitPort(repositoryRoot);
  const red = readMainRed(git);
  if (red.status === "none") return selection;
  if (red.status !== "read") return full("main_red_unreadable");
  const onRed = contains(git, red.marker.redCommit, revision);
  if (onRed === null) return full("main_red_unreadable");
  if (!onRed) return selection;
  // A failure outside the tests, or one without failing files, has no files to stand for it.
  if (red.marker.selectFull) return full("main_red_not_tests");
  return selectCiTests({ eventName, paths, workspace, failingFiles: red.marker.failedFiles });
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
