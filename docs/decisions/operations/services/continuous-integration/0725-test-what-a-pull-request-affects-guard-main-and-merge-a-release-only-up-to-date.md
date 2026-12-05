# ADR-0725: Test what a pull request affects, guard main, and merge a release only up to date

Status: `proposed`
Decision date: 2026-12-05
Amends: [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md) (step 3: pull requests run affected tests; every merge needs the verification check), [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 4 runs on a failed main check; decision 5 gains the release merge window), [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md) (decision 1: `strict` stays off), [ADR-0690](../../../release/packaging/0690-run-full-tests-on-pull-requests-that-carry-release-intent.md) (main's full suite covers pending intent)
Related: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-0686](../../../knowledge/maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md), owner rules `rule_71ba2fb394f82b0827829cd2`, `rule_4506ba89347d1c01582d2042`

## Context

**Pull request checks take 20 minutes.** The last 100 successful pull request Code quality runs before 2026-12-05 09:00Z took 20.7 minutes from creation to completion at the median (p10 17.3, p90 26). In run 47498972938 the critical path was the plan (0.2 minutes), lint (4.4), the slowest of four test shards (10.8), and the verification job (0.2). The `Test reuse shadow` job then kept the run open 3.4 minutes longer. Every shard ran its quarter of all 1,698 test files, whatever the change touched.

**`strict` is off.** ADR-0718 turned on `strict: true` on 2026-12-04. A release pull request then stayed `BEHIND` for hours, because `main` moved again before each update finished its checks, so `strict` was turned off. Protection now requires only `GitGuardian Security Checks`, with `enforce_admins: false`. Haru's probe (`a928a9437`) showed that an agent's API merge skips even that (`pli_c24b7c14`).

**A release merged behind `main` and deadlocked tagging.** Release pull request #1153 kept a candidate prepared from `eab00acb1` (ADR-0712, decision 3) while #1203 and #1204 landed. Its merge, `8b7418d15`, failed `release_artifact_mismatch` and the direct-main release completion check, since its tree was not the tree `c48b5e43c` had verified. While v0.86.0 had no tag, every later main push checked the release metadata as `exact` (`ci-release-metadata.mjs` does until the tag exists) and failed. Release preparation runs only after a passing main check, so nothing could tag. Sena tagged v0.86.0 by hand, as annotated tag `8bc81ab5f` at `c48b5e43c`, after `check-release-ci --full --prepared` reported ready on run 47498164630 (`pli_4308be20`).

**What a change reaches.** Over the last 120 merges into `main`, 29 touched only `apps/ade` and 17 only `apps/cli`. By the timing profile, `repository-knowledge-runtime` holds 43% of test time, `node-runtime` 18%, `cli` 14%, and `ade` 2%. Selecting tests by recorded inputs (ADR-0565) cannot go below 61% of test time, because files with unobserved children or host reads must always run. Selecting by workspace package goes down to 2% for an ADE change.

## Decision

### 1. A pull request runs the tests of what it affects

The plan job selects test files by unit. A unit is a workspace package under `apps/` or `packages/`, or a directory under `scripts/`.

- **A changed file selects its unit.** A selected package also selects every workspace package that depends on it, directly or through others, by a `workspace:` entry in any dependency field. A `scripts/` directory is selected when it changes, or when its files name a selected package, by `@lervo/<name>` or by an `apps/<name>` or `packages/<name>` path. `scripts/quality` is always selected.
- **Recorded readers.** A file outside the units whose only readers the test input ledgers recorded runs just those readers' units, without dependents. These files are `.prettierignore`, `scripts/code-convention-reviews.json`, `.github/PULL_REQUEST_TEMPLATE.md`, `AGENTS.md`, documentation Markdown, and `.changes/`. Without this rule, 21 of the 115 merges would run the full suite only because of these files.
- **The full suite runs** on a push to `main`, an explicit dispatch, and the daily audit. It also runs when a pull request changes any other path outside the units: root configuration, the lockfile, workflows, `.agents/`, `.lervo/`, a `tsconfig`, the Vitest configurations, the timing profile, and the test setup and planner modules. An incomplete diff, missing ancestry, or excessive input selects it too, as for coverage today.
- **Files of a red `main` are added** (decision 2).
- **The plan publishes `testSelection`**, `full` or `affected`, with the number of selected files. Shards run only the selected files. A shard with none reports that and passes. The CI receipt records `testSelection`. A tests receipt is published only for `full`, so reuse by tests digest never takes an affected run for a full one.
- **The shadow job runs only after a full selection.** An affected run's ledgers cover part of the suite.
- **Shards no longer wait for lint.** Lint takes 4.4 minutes and the build 3.6, so waiting made lint the critical path. A lint failure still fails the run.
- **ADR-0690's reason is met on `main`.** A pull request with pending intent no longer runs the full suite itself. Its merge's main check does, and release preparation admits only a passing main check.

**Failure meaning.** A passing affected run says nothing about unselected files. Main's full run decides. Misses come from a test that reads another package without declaring it, or from code that a subprocess loads outside the dependency graph. Decision 2 catches them, and the guard records each one as `selection_miss`.

**Expected effect.** Replayed on the last 115 merges with code changes, the time to the verification check is 5.1 minutes at p25, 13.6 at the median, and 15.3 at p90. That estimate excludes runner queue time. Today the median is about 16 minutes to the check, plus the 3.4 minutes the shadow keeps the run open.

### 2. `main` runs the full suite, and a guard marks it red

- **Every push to `main` runs the full suite**, or reuses a full tests receipt of its digest (ADR-0522, ADR-0565). Its check is never cancelled (ADR-0712).
- **The main guard** is a `workflow_run` workflow on Code quality's push runs on `main`.
  - **Failure on the first attempt:** it reruns the failed jobs once (`main_guard_rerun`). A flaky test then costs one shard's time and no red.
  - **Failure on a later attempt:** `main` is red. The guard writes `refs/lervo/main-red`, a commit whose parent is the red main commit. Its tree holds `main-red.json` with `schemaVersion`, `redCommit`, `run`, `attempt`, `failedJobs`, `failedFiles` (test paths from the failed shards' ledgers), `pullRequest` (from the merge subject, or null), `selectionMiss`, and `at`. A marker whose `redCommit` this commit contains already exists, so the guard only adds the new files to it.
  - **First red after a passing parent:** the guard pushes `git revert -m 1` of that merge to `lervo/main-guard/revert-<sha12>`. It opens the pull request, dispatches its full verification, and comments on the merged pull request with the run and the revert. A revert that conflicts gets only the comment (`main_guard_revert_conflict`). An agent session merges the revert, since a merge by the Actions token starts no main check.
  - **Success:** a passing main check of a commit that contains `redCommit` deletes the marker (`main_guard_cleared`) and closes an open revert pull request.
- **A red `main` stops new merges by checks, not by a hold.** A pull request plan whose tested base contains `redCommit` adds `failedFiles` to its selection. Its run fails until the failure is fixed or reverted, so it cannot merge (decision 5). A pull request whose run passed before the marker existed may still merge, since its tree was verified on its own base.
- **Privacy.** The marker holds commit ids, a run id, job names, repository test paths, and a pull request number. It holds no log output.

### 3. A release pull request merges only up to date

A release-carrying pull request is one whose head adds, over the fetched base, a `chore(cli): prepare release` commit by `lervo-release[bot]` or a `chore(ade): prepare release` commit.

- **The gate.** The provider hook of ADR-0712 also reads, within its 5 seconds, the pull request's head (`refs/pull/<number>/head`, or the named or current branch). It lets an agent's merge of a release-carrying pull request run only when that head contains the fetched base. Otherwise it refuses with `release_pr_behind`.
- **The merge window.** That refusal opens a window for the pull request, kept in `lervo/release-merge-window.json` under the clone's common Git directory, which every worktree on the host shares. It holds `schemaVersion`, `pullRequest`, `preparation`, `openedAt`, `expiresAt`, `sessionDigest`, and `agentId`. While the window is open and the preparation is not on the fetched base, every other agent merge into the repository is refused with `release_merge_window`, naming the pull request and the end time. Each refused attempt on the release pull request moves the end to 60 minutes later, up to 3 hours after opening. The window closes when the preparation is on the base, or when it expires.
- **Bringing it up to date.** The refusal names the way. For `lervo/release-cli`, dispatch release preparation once `main`'s head check passed; ADR-0712's dispatched run refreshes the candidate from it. For a release inside a feature pull request (ADR-0564), dispatch `release-pull-request.yml` for it. An ADE-only release pull request uses `gh pr update-branch`. In each case, merge after the new head's checks pass.
- **API merges.** The hook treats `gh api` calls that `PUT` to `…/pulls/<number>/merge` as merges.
- **Failure meaning.** A head or base that cannot be fetched or read within the budget refuses with `release_unreadable`. A window record that cannot be written is named in the refusal, and the refusal stands. Attempts join the existing record and the `gh_pr_merge_release_held` attention, with the new reasons.

### 4. Tagging does not wait for a green `main` head

Release preparation also runs after a failed or cancelled main push check, for the tag step only, and prepares no candidate there. The tag's own gate is unchanged (ADR-0712, decision 4): the bot's preparation commit passed its dispatched full Code quality run with exact release metadata, and `main` contains it. A red `main` therefore no longer holds back the tag of a release that was verified before it merged.

### 5. Every merge needs the verification check

Branch protection on `main` requires `GitGuardian Security Checks` (app 46505) and `CI verification (lervo-ci-v1)`, with `strict: false` and `enforce_admins: true`. Every path then needs both checks to pass on the head: the web interface, `gh pr merge` with or without `--admin`, and `gh api`. Direct pushes to `main` are refused. This replaces ADR-0718's decision 1 and closes `pli_c24b7c14`. The hook still covers what branch protection cannot express: a release must be up to date, the window, and the tag hold.

Before it is turned on, a probe must show these results. The release pull request's dispatched status satisfies the check. A knowledge publication pull request gets the check. A pull request with a failing check refuses an API merge. Pushes of `refs/lervo/*` still work. GitHub counts a skipped job as passing, and Code quality skips `CI verification` for a same-repository `lervo/release-cli` pull request event. So a person's push to that branch must not leave a skipped check on the head; the verification job reports the delegated result or fails instead. Undo: `PUT` the earlier protection with `enforce_admins: false` and GitGuardian alone.

## Consequences

- Most pull requests finish well before 20 minutes. Changes to `repository-knowledge` or `repository-knowledge-runtime` still run most of the suite.
- `main` can turn red on a miss or on two pull requests that pass apart and fail together, as it already could without `strict`. The guard names it within about one shard rerun, and the next pull request runs its failing files.
- A release merge holds other agents' merges for about one main check and one candidate check, at most 3 hours, instead of leaving the release `BEHIND` for hours.
- No one, admins included, merges past a failed or missing verification check. While GitHub Actions is down, nothing merges until the owner changes protection.

## Limits

- Package selection ignores which files of a package a test imports. The cross-package barrels make a file-level graph no finer for the costliest packages.
- The hook covers agent sessions whose provider hook runs Lervo. A merge from the web interface meets branch protection, not the window.
- The guard cannot revert a red commit that is not a pull request merge. It marks `main` red and comments nowhere.

## Verification

- `scripts/quality/test/ci-test-selection.test.mjs`: a change selects its package and every dependent; `scripts` directories follow the packages they name; root paths, dispatch, schedule, and main pushes select the full suite; a red marker the base contains adds its files.
- `scripts/quality/test/code-quality-workflow.test.mjs`: shards do not need lint, the shadow needs a full selection, and only a full selection publishes a tests receipt.
- `scripts/quality/test/main-guard.test.mjs`: a first failure reruns once, a second one writes the marker and opens the revert, a later red adds files, a passing descendant clears the marker, and a conflict only comments.
- `scripts/release/test/release-preparation-workflow.test.mjs`: a failed main check runs only the tag step, which still needs the preparation's own passing run.
- `apps/cli/test/gh-pr-merge-release-held.test.ts`: a behind release pull request is refused and opens the window; other merges are refused until its preparation is on the base or the window expires; an up-to-date one merges; a `gh api` merge is held the same way.
- After the change, measured over at least 30 pull request runs: the median from creation to completion, and to the verification check, against 20.7 minutes.

## Rollout

1. This ADR, reviewed by Bora (Sena).
2. Decision 1 and the shadow change, one workflow and `scripts/quality` pull request, then the measurement (Sena).
3. Decisions 2 and 4: the main guard and the tag-only reconcile (Sena).
4. Decision 3 in the CLI, released as a `minor` change in the next batched release (Sena).
5. Decision 5, after the probe; reported after the fact with its undo (Sena).
