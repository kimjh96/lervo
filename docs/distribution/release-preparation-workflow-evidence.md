# Release preparation workflow evidence

## Current configuration and authority

[ADR-0496](../decisions/operations/services/0496-share-exact-ci-builds-and-separate-release-generation-from-verification.md) amends [ADR-0221](../decisions/release/packaging/0221-reviewed-cli-release-preparation.md). `.github/workflows/release-preparation.yml` now follows completed successful Code quality **push** runs on main, or explicit main-only dispatch. After a push run that did not pass, it runs only the tag step (`TAG_ONLY`, [ADR-0725](../decisions/operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), decision 4): admission and every candidate effect are skipped, and the tag still requires its preparation's own passing dispatched run. When that step creates the tag, the next step reruns the failed main check in full, so it plans `generated` metadata. The former every-push, 120-minute whole-repository check is replaced by a 30-minute generation/handoff job. This is a source configuration change, not an observed hosted duration.

The `cli-release-preparation` group serializes effects without cancellation. The job retains actions, contents, and pull-request write permissions, full-history checkout, frozen installation, and Node 22.13.0. It contains no npm publication or staging command.

Admission validates the workflow ID, repository, exact revision, branch, event, successful conclusion, and aggregate job, and that the remote's main contains the revision ([ADR-0712](../decisions/operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md)). Git reads the containment after fetching main, so it costs no API request, and a Git failure refuses admission. Stale or unsupported observations perform no release mutation; API failures grant no authority. A rate-limited GitHub read during admission or release matrix planning, HTTP 403 "API rate limit exceeded" or a secondary limit or 429, waits 1, 2, 4 and 8 minutes and reads again, logging `github_api_rate_limited` each time. It then fails as before. A GitHub server error, HTTP 5xx, waits 10, 20, 40 and 80 seconds and reads again, logging `github_api_server_error` each time, with its own count; on 2026-12-04 one jobs listing answered 502 to five of eight identical reads and stopped the v0.83.0 tag twice. Any other API failure fails at once. A later merge does not supersede a verified revision, so admission never reads main again; a revision main does not contain is refused with `release_revision_not_on_main`. The release matrix `plan` job allows 20 minutes so the full 15-minute wait can finish. Source release completion uses the source parent as an explicit base, including manual retries.

## Generation and reviewed candidate

Pending release intent creates a candidate through the existing exact plan/apply generators. An open candidate whose parent main contains stays while main moves (`release_pr_kept`): intent merged after its preparation waits for the next release, and the reconcile only makes sure the candidate's verification started. A dispatched run, a parent main no longer contains, or a pull request GitHub reports as conflicting refreshes it. A candidate whose parent is the exact source is revalidated rather than regenerated. Fresh generation verifies manifest and SBOM. Both paths run base-bound completion, require a clean worktree, and restrict the committed diff to:

- `apps/cli/package.json`
- `apps/cli/release-artifact-manifest.json`
- `apps/cli/release-sbom.cdx.json`
- `pnpm-lock.yaml`
- `.changes/current-release.md`
- `.changes/relint_*.yaml`

The fixed branch updates with an exact observed predecessor lease, including an absent-ref lease. It never uses an unconditional forced ref reset. Admission runs once, before generation.

The generated PR preserves all template sections and reports generation evidence. Full candidate verification remains unchecked. Only its marked Lervo-managed body block is updated; user text outside the block remains byte-identical. An existing unmarked or ambiguous body stops reconciliation instead of being overwritten. Migrating an old PR body requires explicit review of its ownership.

Code quality is explicitly dispatched with the expected candidate SHA and source base. Matching successful or active dispatches suppress duplicates; failed and cancelled attempts remain retryable. Same-repository automated PR events delegate to dispatch. Source-main success never substitutes for candidate success.

## Exact tag and platform handoff

A short `route` job on `ubuntu-latest` chooses the reconcile runner from the exact source revision. Preparing the release pull request builds the darwin native files (ADR-0564), and those bytes follow the toolchain ([ADR-0581](../decisions/release/packaging/0581-build-darwin-native-files-with-one-pinned-xcode.md)). With pending intent, the route job looks for a Code quality build on `main` with identical native inputs and validates it. When one exists, the reconcile runs on `ubuntu-latest` and restores those bytes before `pnpm build`; when none exists, it runs on `macos-15` with Xcode 26.3 selected by `DEVELOPER_DIR` and compiles them ([ADR-0590](../decisions/release/packaging/0590-reuse-verified-darwin-native-builds-for-identical-inputs.md)). A Linux reconcile with pending intent that cannot restore the build fails before generating anything. When the route job itself fails, the reconcile runs on `macos-15`. With no pending intent the reconcile job can only tag, so it runs on `ubuntu-latest`. On 2026-11-17 the macOS queue cancelled the v0.25.2 tag job four times after 15 minutes without a runner; tag creation no longer waits for that queue.

Every admitted run then tags a merged release that has no tag yet, at its preparation commit: the newest `lervo-release[bot]` commit `chore(cli): prepare release` on main that sets the source's CLI version ([ADR-0712](../decisions/operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md)). The tag requires that commit's dispatched Code quality run to have passed in full: four test shards, manifest/SBOM in exact metadata mode, distribution checks, and aggregate success. A documentation-only success cannot authorize a tag. The tag owner validates the preparation's own metadata and approval plan, creates the annotated tag there, and dispatches the unchanged three-platform matrix when no matching run exists. A version whose tag names another commit is left alone, and an untagged version that no preparation sets fails the step visibly. Release pull requests merge with a merge commit, so the preparation stays on main. Neither a cancelled check of the release merge nor intent merged after it leaves a release untagged.

Only the preparation's own dispatched run admits its tag; another commit's success cannot substitute for it. Tag planning or preparation alone does not establish packed-consumer, signed-attestation, deployment, npm publication, or hosted acceptance.

## Evidence boundary

[Local implementation evidence](../evidence/quality/ci-cost-and-duration-implementation.md) records the observed checks. [The CI roadmap](../roadmap/operations/ci-cost-and-duration.md) keeps hosted rollout and seven-day lifecycle-cost acceptance separate. No redesigned workflow was dispatched, tag created, or package published during local implementation.
