/** Files that only release preparation commits (ADR-0572). */
export const RELEASE_METADATA_FILES = Object.freeze([
  "apps/cli/release-artifact-manifest.json",
  "apps/cli/release-sbom.cdx.json",
]);

const versionPattern = /^\d+\.\d+\.\d+$/u;
const revisionPattern = /^[a-f0-9]{40}$/u;
// The fallback candidate branch and the commit that release preparation adds to a pull request
// (`scripts/release/lib/release-preparation-commit.sh`) name a prepared release head.
const releaseCandidateBranch = "lervo/release-cli";
/** The branches on which a CLI and an ADE release candidate are prepared and verified. */
export const RELEASE_CANDIDATE_BRANCHES = Object.freeze([
  releaseCandidateBranch,
  "lervo/release-ade",
]);
/** The subject of the commit that prepares each component's release. */
export const RELEASE_PREPARATION_SUBJECTS = Object.freeze({
  cli: "chore(cli): prepare release",
  ade: "chore(ade): prepare release",
});
/** The CLI preparation commit as `git log --format=%an%x00%s` prints it. */
/** The commit author that prepares releases. */
export const RELEASE_BOT = "lervo-release[bot]";

export const PREPARED_CLI_RELEASE_COMMIT = `${RELEASE_BOT}\0${RELEASE_PREPARATION_SUBJECTS.cli}`;

/**
 * Decides how a run verifies the committed CLI release manifest and SBOM (ADR-0572, ADR-0588).
 *
 * `exact` requires the committed files to equal this build's. It applies when the tree's CLI
 * version has no release tag yet, because such a tree is a release candidate that the tag may
 * name, and when the verified change edits the files, because only exact bytes may be committed.
 * An edit that leaves the files byte-identical to the tag of the tree's version is the merge of
 * that tagged release (ADR-0767): the tag's own run verified those bytes, so it is `generated`.
 * A pull request run is the exception to the first rule: no tag can name a pull request merge
 * commit, so one that keeps its base's untagged version, leaves the files alone, and is not a
 * prepared release head is `generated` (ADR-0588). `generated` also applies to every tree whose
 * CLI version is already released: the build generates the files and the run reports them, while
 * the committed files keep the last prepared bytes until the next preparation. Unknown changes,
 * versions, tags, bases, or heads select `exact`.
 *
 * `pullRequest` is `{ baseRevision, headRevision, headRef }` for a `pull_request` run and absent
 * otherwise.
 */
export function planReleaseMetadataVerification({ git, revision, paths, pullRequest }) {
  if (paths === null) return "exact";
  const version = cliVersion(git, revision);
  if (version === null) return "exact";
  const tagged = taggedCommit(git, version);
  // A release merge under ADR-0767 edits the files to the bytes its tag already verified. When
  // `main` moved after preparation, this tree differs from the tagged one, so exact would fail.
  if (paths.some((path) => RELEASE_METADATA_FILES.includes(path)))
    return tagged !== null && carriesTaggedMetadata(git, revision, tagged) ? "generated" : "exact";
  if (tagged !== null) return "generated";
  return pullRequest && unpreparedPullRequest(git, pullRequest, version) ? "generated" : "exact";
}

function taggedCommit(git, version) {
  try {
    return git(["rev-parse", "--verify", "--quiet", `refs/tags/v${version}^{commit}`]).trim();
  } catch {
    return null;
  }
}

// True only when the committed files are byte-identical to the ones the version's tag names.
function carriesTaggedMetadata(git, revision, tagged) {
  try {
    git(["diff", "--quiet", tagged, revision, "--", ...RELEASE_METADATA_FILES]);
    return true;
  } catch {
    return false;
  }
}

function cliVersion(git, revision) {
  try {
    const { version } = JSON.parse(git(["show", `${revision}:apps/cli/package.json`]));
    return typeof version === "string" && versionPattern.test(version) ? version : null;
  } catch {
    return null;
  }
}

// True only when the pull request provably keeps its base's CLI version and its head is not one
// that release preparation produced.
function unpreparedPullRequest(git, { baseRevision, headRevision, headRef }, version) {
  if (headRef === releaseCandidateBranch) return false;
  if (!revisionPattern.test(baseRevision ?? "") || !revisionPattern.test(headRevision ?? ""))
    return false;
  if (cliVersion(git, baseRevision) !== version) return false;
  try {
    return (
      git(["log", "-1", "--format=%an%x00%s", headRevision]).trim() !== PREPARED_CLI_RELEASE_COMMIT
    );
  } catch {
    return false;
  }
}
