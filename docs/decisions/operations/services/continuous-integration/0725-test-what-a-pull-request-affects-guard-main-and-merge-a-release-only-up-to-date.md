# ADR-0725: Test what a pull request affects, guard main, and merge a release only up to date

Status: `accepted`
Decision date: 2026-12-05
Superseded in part by: [ADR-0788](0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (decision 3)
Amends: [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md) (step 3: pull requests run affected tests; every merge needs the verification check), [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 4 runs on a failed main check; decision 5 gains the release merge window), [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md) (decision 1: `strict` stays off), [ADR-0690](../../../release/packaging/0690-run-full-tests-on-pull-requests-that-carry-release-intent.md) (main's full suite covers pending intent)
Amended by: [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), [ADR-0746](0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md) (decision 3: the release wait asks the same of the same pull requests), [ADR-0749](../../../release/packaging/0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md), [ADR-0767](0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (decision 3: a tagged CLI release merges behind the base and opens no window), [ADR-1018](../run-recovery/1018-let-a-reruns-own-end-wake-the-main-guard.md) (decision 2: nobody dispatches the guard for a rerun), [ADR-1187](../merge-admission/1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md) (decision 2)
Amended by: [ADR-0983](../main-test-place/0983-keep-one-main-run-testing-while-merges-continue.md) (decision 2, until ADR-1044), [ADR-1192](../merge-admission/1192-start-what-follows-a-merge-from-one-place-and-judge-main-by-a-dispatched-check-too.md), [ADR-1159](../merge-admission/1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md) (decision 1), [ADR-1035](../merge-admission/1035-rerun-what-mains-change-reaches-after-a-recorded-pass.md), [ADR-1044](../main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (decision 2)
Amended by: [ADR-1211](../merge-admission/1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md), [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
Related: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-0708](../../../knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (knowledge publication pull requests are retired), owner rules `rule_71ba2fb394f82b0827829cd2`, `rule_4506ba89347d1c01582d2042`

## Context

**Pull request checks take 20 minutes.** The last 100 successful pull request Code quality runs before 2026-12-05 09:00Z took 20.7 minutes from creation to completion at the median (p10 17.3, p90 26). In run 47498972938 the critical path was the plan (0.2 minutes), lint (4.4), the slowest of four test shards (10.8), and the verification job (0.2). The `Test reuse shadow` job then kept the run open 3.4 minutes longer. Every shard ran its quarter of all 1,698 test files, whatever the change touched.

**`strict` is off.** ADR-0718 turned on `strict: true` on 2026-12-04. A release pull request then stayed `BEHIND` for hours, because `main` moved again before each update finished its checks, so `strict` was turned off. Protection now requires only `GitGuardian Security Checks`, with `enforce_admins: false`. Haru's probe (`a928a9437`) showed that an agent's API merge skips even that (`pli_c24b7c14`).

**A release merged behind `main` and deadlocked tagging.** Release pull request #1153 kept a candidate prepared from `eab00acb1` (ADR-0712, decision 3) while #1203 and #1204 landed. Its merge, `8b7418d15`, failed `release_artifact_mismatch` and the direct-main release completion check, since its tree was not the tree `c48b5e43c` had verified. While v0.86.0 had no tag, every later main push checked the release metadata as `exact` (`ci-release-metadata.mjs` does until the tag exists) and failed. Release preparation runs only after a passing main check, so nothing could tag. Sena tagged v0.86.0 by hand, as annotated tag `8bc81ab5f` at `c48b5e43c`, after `check-release-ci --full --prepared` reported ready on run 47498164630 (`pli_4308be20`).

**What a change reaches.** Over the last 120 merges into `main`, 29 touched only `apps/ade` and 17 only `apps/cli`. By the timing profile, `repository-knowledge-runtime` holds 43% of test time, `node-runtime` 18%, `cli` 14%, and `ade` 2%. Selecting tests by recorded inputs (ADR-0565) cannot go below 61% of test time, because files with unobserved children or host reads must always run. Selecting by workspace package goes down to 2% for an ADE change.

## Decision

### 1. A pull request runs the tests of what it affects

The plan job selects test files by unit. A unit is a workspace package under `apps/` or `packages/`, or a directory under `scripts/`.

- **A changed file selects its unit.** It also selects every unit that depends on it, directly or through others, by a `workspace:` entry or by an import (`@lervo/<name>` or a relative specifier) in code outside tests, declared or not: `scripts/release` imports `scripts/shared`. A repository-wide test checks that every import between units is covered. A `scripts/` directory is selected when it changes, or when its files name a selected package, by `@lervo/<name>` or by an `apps/<name>` or `packages/<name>` path. `scripts/quality` is always selected.
- **What a package's tests load or run.** A package's tests also run when a unit they import or mock, run by built path (`apps/cli/dist/bin.js`) or script path, or name by a relative path changed, declared or not. Node-runtime's supervision tests run the CLI bundle without declaring the CLI. Fixture strings name nothing.
- **Recorded readers.** A file outside the units whose only readers the test input ledgers recorded runs just those readers' units, without dependents. These files are `.prettierignore`, `scripts/code-convention-reviews.json`, `.github/PULL_REQUEST_TEMPLATE.md`, `AGENTS.md`, documentation Markdown, and `.changes/`. Without this rule, 21 of the 115 merges would run the full suite only because of these files.
- **The full suite runs** on a push to `main`, an explicit dispatch, and the daily audit. It also runs when a pull request changes any other path outside the units: root configuration, the lockfile, workflows, `.agents/`, `.lervo/`, a `tsconfig`, the Vitest configurations, the timing profile, the test setup modules, and the planner that chooses the selection. An incomplete diff, missing ancestry, or excessive input selects it too, as for coverage today.
- **Files of a red `main` are added** (decision 2).
- **The plan publishes `testSelection`**, `full` or `affected`, with the number of selected files. Shards run only the selected files. A shard with none reports that and passes. The CI receipt records `testSelection`. A tests receipt is published only for `full`, so reuse by tests digest never takes an affected run for a full one.
- **The shadow job runs only after a full selection.** An affected run's ledgers cover part of the suite.
- **Shards no longer wait for lint.** Lint takes 4.4 minutes and the build 3.6, so waiting made lint the critical path. A lint failure still fails the run.
- **ADR-0690's reason is met on `main`.** A pull request with pending intent no longer runs the full suite itself. Its merge's main check does, and release preparation admits only a passing main check.

**Failure meaning.** A passing affected run says nothing about unselected files; main's full run decides, and decision 2 records each miss as `selection_miss`.

**Expected effect.** Replayed on the last 115 merges with code changes, the selection runs 21% of test time at p25 and 85% at the median: changes reaching `repository-knowledge-runtime` still run most of the suite. In probe run 47507301425 (one ADE file), shard jobs took about 1 minute instead of 9 to 12, and the path to the check, without runner queue time, about 5.3 minutes.

### 2. `main` runs the full suite, and a guard marks it red

Every push to `main` runs the full suite, or reuses a full tests receipt of its digest (ADR-0522, ADR-0565), and is never cancelled (ADR-0712). A `workflow_run` guard reads each finished push run's failed jobs and steps. The CI reference holds the marker's fields.

- **Release metadata failures wait for the tag.** A release merge fails its `exact` metadata steps until the tag exists, and a rerun of failed jobs keeps that plan. The guard marks nothing before the tag; the tag-only reconcile reruns the failed check in full once it tags. A metadata failure that outlives a full rerun with the tag in place marks `main` red with `selectFull`, without a revert.
- **A first failure is rerun once**, so a flaky test costs one shard and no red. A rerun that passes is a `flake`.
- **A second failure marks `main` red** in `refs/lervo/main-red`: a commit on the red commit whose `main-red.json` holds the first and latest red commits, failed jobs, failing test files from the shard ledgers, and `selectFull` when a non-test job failed or no file was named. Its `cause` is `selection_miss` when the merged pull request's own selection skipped a failing file, `combined` when it ran and passed them, else `unknown`. Writes lease the marker read; a run that loses rereads and decides again, so the workflow needs no concurrency group, which would cancel a pending run. The marker is written before the revert and its comment, so neither can leave `main` unmarked.
- **The revert.** A pull request merge whose parent's push check passed is reverted on `lervo/main-guard/revert-<sha12>`, verified by dispatch, and commented on. Its number is recorded as soon as the pull request exists. A merge that brings a release preparation is only marked and commented on, since decision 4 may already have tagged it. An agent session merges the revert; a merge by the Actions token starts no main check.
- **Clearing.** Checks finish out of order, so only a passing commit that contains the latest red commit clears the marker and closes an open revert.
- **A red `main` stops merges by checks.** A pull request plan on a base that contains the red commit adds the failing files, or runs the full suite when `selectFull` is set, so its run fails until the break is fixed or reverted. An unreadable marker selects the full suite.

### 3. A release pull request merges only up to date

A release-carrying pull request is one whose head adds, over the fetched base, a `chore(cli): prepare release` commit by `lervo-release[bot]` or a `chore(ade): prepare release` commit.

- **The gate.** The provider hook of ADR-0712 also reads, within its 5 seconds, the pull request's head (`refs/pull/<number>/head`, or the named or current branch). It lets an agent's merge of a release-carrying pull request run only when that head contains the fetched base. Otherwise it refuses with `release_pr_behind`.
- **The merge window.** That refusal opens a window for that release, the CLI's or the ADE's by its preparation's subject, in `lervo/release-merge-window.json` under the clone's common Git directory, shared by every worktree on the host. The same release, merged under the window's pull request number or by branch, or as a refreshed candidate, is never held by its own window; a lookalike preparation under another number is. Until the base contains its preparation, other agent merges into the base are refused with `release_merge_window`, except a pull request into another branch, which the first parent of `refs/pull/<number>/merge` shows without asking GitHub. A red `main` pauses the window, since the release cannot be updated then and the revert must merge. Each refusal extends it to an hour ahead, and one release holds merges three hours at most.
- **Bringing it up to date.** The refusal names the way. For `lervo/release-cli`, dispatch release preparation once `main`'s head check passed; ADR-0712's dispatched run refreshes the candidate from it. For a release inside a feature pull request (ADR-0564), dispatch `release-pull-request.yml` for it. An ADE-only release pull request uses `gh pr update-branch`. In each case, merge after the new head's checks pass.
- **API merges.** The hook treats a `gh api` call that sends a method other than `GET` to `…/pulls/<number>/merge`, as a path or URL, as a merge. A GraphQL `mergePullRequest` names no pull request the hook can read, so a release repository refuses it as unreadable.
- **Failure meaning.** A head or base that cannot be fetched or read within the budget refuses with `release_unreadable`. A window record that exists but does not read refuses too. A window record that cannot be written is named in the refusal, and the refusal stands. Attempts join the existing record and the `gh_pr_merge_release_held` attention, with the new reasons.

### 4. Tagging does not wait for a green `main` head

Release preparation also runs after a failed or cancelled main push check, for the tag step only, and prepares no candidate there. The tag's own gate is unchanged (ADR-0712, decision 4): the bot's preparation commit passed its dispatched full Code quality run with exact release metadata, and `main` contains it. A red `main` therefore no longer holds back the tag of a release that was verified before it merged.

### 5. Every merge needs the verification check

Branch protection on `main` requires `GitGuardian Security Checks` (app 46505) and `CI verification (lervo-ci-v1)` from GitHub Actions (app 15368), with `strict: false` and `enforce_admins: true`. Pinning the app keeps a commit status of that name from another token from satisfying it. Every path then needs both checks on the head: the web interface, `gh pr merge` with or without `--admin`, and `gh api`. Direct pushes to `main` are refused. This replaces ADR-0718's decision 1 and closes `pli_c24b7c14`. The hook still covers what protection cannot express: the up-to-date release, the window, and the tag hold.

GitHub counts a skipped job as passing, so no pull request event may skip Code quality's aggregate: a person's push to `lervo/release-cli` runs ordinary verification. Before protection is turned on, a probe must show that the release candidate's dispatched status satisfies the pinned check, as do a guard revert opened by the Actions token and a release prepared inside a feature pull request. A status of the same name from a user token must not, and a failing check run beside a successful status must refuse the merge. An API merge with a failing check must be refused, and pushes of `refs/lervo/*` must still work. Undo: `PUT` the earlier protection with `enforce_admins: false` and GitGuardian alone.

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

- `scripts/quality/test/ci-test-selection.test.mjs`: a change selects its package and every dependent, and the packages whose tests load or run it; fixture strings name nothing; `scripts` directories follow the packages they name; root paths, dispatch, schedule, and main pushes select the full suite; a red marker the base contains adds its files.
- `scripts/quality/test/code-quality-workflow.test.mjs`: shards do not need lint, the shadow needs a full selection, and only a full selection publishes a tests receipt.
- `scripts/quality/test/main-guard.test.mjs`: a first failure reruns once; a second marks and reverts; a release merge is marked, not reverted; release metadata failures mark nothing and rerun whole once tagged; a fix that passes before a later red commit leaves the mark; a lost lease merges the files; a non-test failure selects the full suite; each cause.
- `scripts/release/test/release-preparation-workflow.test.mjs`: a failed main check runs only the tag step, which still needs the preparation's own passing run.
- After the change, measured over at least 30 pull request runs: the median from creation to completion, and to the verification check, against 20.7 minutes.

## Rollout

1. This ADR, reviewed by Bora (Sena).
2. Decision 1 and the shadow change, one workflow and `scripts/quality` pull request, then the measurement (Sena).
3. Decisions 2 and 4: the main guard and the tag-only reconcile (Sena).
4. Decision 3 in the CLI, released as a `minor` change in the next batched release (Sena).
5. Decision 5, after the probe; reported with its undo (Sena); applied 2026-12-06 (#1262).
