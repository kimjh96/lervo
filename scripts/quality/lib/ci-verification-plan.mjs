import { execFileSync } from "node:child_process";

import { classifyCiChanges } from "./ci-change-classification.mjs";
import { planReleaseMetadataVerification } from "./ci-release-metadata.mjs";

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
  let baseRevision = suppliedBase;
  let paths;
  try {
    if (!revisionPattern.test(baseRevision ?? ""))
      baseRevision = git(["rev-parse", "HEAD^"]).trim();
    git(["cat-file", "-e", `${baseRevision}^{commit}`]);
    if (suppliedBase && suppliedBase !== baseRevision) throw new Error("ci_base_unknown");
    paths = git(["diff", "--no-renames", "--name-only", "-z", baseRevision, revision])
      .split("\0")
      .filter(Boolean);
  } catch {
    paths = null;
    baseRevision = suppliedBase ?? "0".repeat(40);
  }
  // ADR-0690: a pull request that adds release intent runs its tests like any other, because
  // batched releases merge it unprepared.
  const classification = classifyCiChanges(paths, !["push", "pull_request"].includes(eventName));
  // A pull request's recorded base can predate main. Its merge commit's first parent is the main
  // it would merge into, so release metadata judges only the pull request's own changes there,
  // never a release merge that landed on main after the recorded base (pli_73fbf0b7).
  const currentBase =
    eventName === "pull_request" && paths !== null
      ? pullRequestMergeBase(git, revision, event.pull_request?.head?.sha)
      : null;
  const metadataPaths =
    currentBase === null
      ? paths
      : git(["diff", "--no-renames", "--name-only", "-z", currentBase, revision])
          .split("\0")
          .filter(Boolean);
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
      paths: metadataPaths,
      pullRequest:
        eventName === "pull_request" && suppliedBase === baseRevision
          ? {
              baseRevision: currentBase ?? baseRevision,
              headRevision: event.pull_request?.head?.sha,
              headRef: event.pull_request?.head?.ref,
            }
          : undefined,
    }),
    changedPathCount: paths?.length ?? null,
  };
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
