# ADR-0712: Release from a verified commit and never cancel a main check

Status: `accepted`
Decision date: 2026-12-04
Amended by: [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decisions 4 and 5), [ADR-0750](0750-refresh-a-kept-release-candidate-once-from-the-release-wait.md) (the release wait dispatches the refresh of decision 3), [ADR-0767](0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (decision 4: the tag step can read a pinned release pull request), [ADR-0788](0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (decision 5 is superseded: no hook holds a merge)
Amends: [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md) (rollout step 4: release preparation and main checks), [ADR-0615](../../../release/packaging/0615-version-the-ade-apart-from-the-cli.md) (the ADE tag names the preparation commit), [ADR-0686](../../../knowledge/maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md) (intent merged before the tag no longer leaves a version untagged; agent merges read the same signals)
Amended by: [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), [ADR-0781](0781-fail-a-blocked-dispatched-release-preparation-with-its-reason.md) (a blocked dispatched release preparation fails with its reason), [ADR-0800](0800-verify-the-ade-inside-the-required-check.md) (`ade.yml` and its concurrency group are gone; the ADE checks run in Code quality's)
Amended by: [ADR-0983](../main-test-place/0983-keep-one-main-run-testing-while-merges-continue.md) (decision 1: a push leaves its tests out while another main run carries them)
Amended by: [ADR-1033](../run-recovery/1033-start-a-run-without-waiting-for-the-one-it-replaces.md) (decision 1: each run has its own group), [ADR-1044](../main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (decision 1), [ADR-1192](../merge-admission/1192-start-what-follows-a-merge-from-one-place-and-judge-main-by-a-dispatched-check-too.md) (decision 3)
Related: [ADR-0564](../0564-prepare-the-release-inside-the-feature-pull-request.md), [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), owner rule `rule_4506ba89347d1c01582d2042`

## Context

A release could start only from `main`'s head, and every merge into `main` stopped the check that release preparation waited for. From 2026-12-03 06:26Z to 2026-12-04 04:58Z, GitHub recorded 100 Code quality runs for pushes to `main`:

| Outcome            | Runs | What happened                                                  |
| ------------------ | ---- | -------------------------------------------------------------- |
| cancelled          | 77   | the next merge cancelled them, after 4.7 minutes at the median |
| passed, reused     | 9    | a pull request had verified the same tree; 1.2 to 1.5 minutes  |
| passed, full suite | 13   | 10 to 30 minutes                                               |
| running            | 1    |                                                                |

CLI release preparation ran 100 times in the same period: 76 skipped, 17 passed, 5 failed, and 2 cancelled. v0.83.0 shipped only after `main` was locked with `lock_branch`, because a merge at 23:06Z restarted the release again.

Four mechanisms caused this:

1. **Main checks share one concurrency group.** Code quality, Commit convention, and ADE group their runs by ref with `cancel-in-progress: true`. A push to `main` cancels the check of the commit before it. GitHub also replaces a pending run in the same group.
2. **Preparation admits only `main`'s head.** `observeReleaseCi` returns `release_main_superseded` when `main` moved, and the candidate step asks four times. Each ask reads the main ref twice, the workflow, the run, and its jobs: about 20 API calls per candidate while the installation's rate limit was being hit.
3. **The tag waits for the release merge's own check.** The tag is created only when a passing main check finds no pending intent. The next merge cancels the release merge's check. A merge that adds intent turns the next run into a new candidate, and the tag is never created.
4. **The ADE tag reads the pushed head.** An ADE intent merged after preparation stops `ade-v<version>`.

## Decision

### 1. A main check is never cancelled

Code quality, Commit convention, and ADE group a push to `main` by its commit, not by its ref, and cancel only runs that are not pushes:

```yaml
concurrency:
  group: code-quality-${{ github.workflow }}-${{ github.event_name == 'push' && github.sha || github.ref }}
  cancel-in-progress: ${{ github.event_name != 'push' }}
```

A pull request's run and a dispatched release run are still cancelled by a newer one for the same ref. Each commit on `main` keeps its own check. One whose tree a pull request already verified reuses that result (ADR-0565), 1.2 to 1.5 minutes as measured; the rest run the full suite. ADR-0704's up-to-date measurement counts those full runs.

### 2. Preparation starts from a verified commit that `main` contains

Admission accepts a revision when its Code quality push run passed and `main` contains it. Git reads the containment (`fetch origin main`, then `merge-base --is-ancestor`), which costs no API request. A revision `main` does not contain is refused with `release_revision_not_on_main`, and a Git failure refuses too. The candidate step admits once instead of four times, so admitting a candidate costs three API calls instead of about 20. A later merge can no longer supersede a verified commit.

### 3. An open candidate stays while `main` moves

Before preparing, the reconcile reads the open release pull request. It keeps the candidate, with disposition `release_pr_kept`, when all of these hold:

- the candidate's parent and the run's source are on one line of `main`: the parent contains the run's source, or the run's source contains the parent and the candidate's own verification has not failed;
- GitHub does not report the pull request as conflicting;
- the run is not a `workflow_dispatch`.

Intent merged after preparation waits for the next release, as batching asks (`rule_4506ba89347d1c01582d2042`). A dispatched run refreshes the candidate from the newest verified commit.

Main checks finish out of order, so a run's source can be older than the candidate's parent. On 2026-12-05, Code quality for `45b2401c5` finished after the one for its child `998b48d42`. Its release run 47495195481 then replaced candidate `0083c7057`, prepared from `998b48d42`, with `6da4bc3ab`, prepared from `45b2401c5`, a release without #1172 (pli_813e018e). An older source therefore keeps the newer candidate too.

A candidate's verification fails when the newest completed `workflow_dispatch` run of Code quality or of the CLI release matrix for its commit on `lervo/release-cli` concluded `failure`, `timed_out`, or `startup_failure`. A cancelled run gives no verdict. Keeping such a candidate only dispatches the same failing commit again. On 2026-12-08, candidate `8cce10f16` stayed on ancestry alone and failed five dispatches from 10:31Z to 12:17Z on a packed smoke bug that #1523 had already fixed on `main` (pli_5d0fb08e). A newer source therefore refreshes a failed candidate. A source no newer than the parent still keeps it, because that source cannot carry a fix the candidate lacks.

For the same reason a run can start after a release merged, from a source that lacks that merge. The source still names the previous version and holds the intent the release consumed, so it can only prepare the released version again. On 2026-12-24, runs 51475485001 and 51482282111 did this after v0.105.12 and v0.105.13 merged and failed with `release_version_already_tagged`. Before preparing, the reconcile therefore compares the version at its source with the version on `main`. When they differ, it prepares nothing, prints a notice that names the merged version, and ends with disposition `release_source_superseded`. The check of the release merge, or of a newer commit, prepares the next release. A version that cannot be read fails the run (`release_version_unreadable`). The ADE reconcile applies the same rule to the ADE version. A release that is tagged but not merged still fails the preparation, because someone must merge it (ADR-0767, Limits).

### 4. A release tag names its preparation commit

After the candidate step, every admitted reconcile looks for a released version without a tag, from its verified source commit.

- **CLI.** The version comes from `apps/cli/package.json` at the source. The preparation commit is the newest `lervo-release[bot]` commit `chore(cli): prepare release` on `main` that sets that version; a later edit of the release notes by anyone else cannot take its place. An untagged version that no such commit sets fails the step visibly. If the version has no `v<version>` tag, the tag needs that commit's dispatched Code quality run to have passed with full coverage and exact release metadata. The tag is created there, and the CLI release matrix runs for it. A version whose tag names another commit is left alone, and a tag already on the preparation only restarts a matrix that never started.
- **ADE.** The ADE release workflow tags the newest `chore(ade): prepare release` commit (ADR-0615) that sets the ADE version, not the pushed head, and fails visibly when none does. Preparation consumed every ADE intent there, so a later intent no longer stops the tag.
- **Merge commits only.** Release pull requests merge with a merge commit, as they already do, so the preparation commit and its subject stay on `main`. A squash merge would leave no preparation to find, and the tag step would fail visibly.

Before this, `main` had to be up to date with the release pull request, so the release merge's tree equalled its preparation commit's. The tagged bytes are the bytes that were verified, now even when `main` moved. A cancelled check on the release merge, or intent merged after it, no longer blocks the tag.

`evaluateReleaseCi` accepts a run off `main` only for this tag: the event is `workflow_dispatch`, full coverage is required, the run is exact for the revision, and `main` contains it. The branch is the release candidate's or, for a release prepared inside a feature pull request (ADR-0564), that pull request's. Everything else still needs a push run on `main`.

### 5. Between a release merge and its tag, an agent's merge into `main` is refused

The provider's pre-tool hook refuses an agent session's `gh pr merge` into the checkout's repository while `main` carries a release that has no tag yet, and records the attempt, as ADR-0704 step 2 records `git_push_verify_skipped`. The signal is ADR-0686's first: a `lervo-release[bot]` preparation on the fetched base that no `v*` tag contains. The hook first fetches the base into `origin`'s remote-tracking ref and the `v*` tags into local tags, so a release merged or tagged since the checkout's last fetch is seen, then reads the signal from local Git. Unlike ADR-0686, it never asks the remote for its tags with `git ls-remote`, which ADR-0700 forbids in agents' work. Neither step costs an API request. It reads only for a `gh pr merge` call, only in a checkout with an `origin`, and only where the fetched base carries the release workflows.

An open release pull request holds nothing. With decisions 2 to 4 a merge no longer restarts or blocks a release, and a candidate can stay open for hours while it waits for review and checks. Refusing merges for that long would automate the freeze this ADR removes. The window left is short: from the release merge until the next admitted run tags it.

- **Another repository.** A merge whose `--repo` or `-R` names another `owner/name` than the checkout's `origin` runs. One that names the same repository is refused like any other.
- **Unreadable signal.** A fetch or Git read that fails, or that does not finish within the shared 5 seconds, refuses the merge with `release_unreadable`, since a merge cannot be undone and the agent can try again (`rule_71ba2fb394f82b0827829cd2`).
- **Attempt record.** `.lervo/state/knowledge/gh-pr-merge-release-held.json` under the evidence root, the newest 32 attempts of the last day. Each holds `at`, `provider`, `sessionDigest` (sha256 of the provider session), `agentId` or null, `pullRequest` (the named number or null), and `reason` (`release_in_flight` or `release_unreadable`). It holds no command text, title, or branch.
- **Attention.** `gh_pr_merge_release_held` shows each attempt for a day.
- **Failure meaning.** A record that cannot be written in time is named in the refusal; the refusal stands.

## Consequences

- No merge cancels a main check, and release preparation no longer skips because `main` moved.
- More main checks run to the end. Each one whose tree was not verified on a pull request costs a full suite, about 20 minutes on four Linux shards. The repository is public, so this costs queue time, not money.
- A release ships the bytes of its preparation commit. Commits merged after preparation wait for the next release.
- The tag can name a commit off `main`'s first-parent line, reachable through the release merge.

## Limits

- The refusal covers only sessions whose provider hook runs Lervo. It does not see a merge from GitHub's web interface, an auto-merge armed earlier with `gh pr merge --auto` that GitHub completes later, or a merge through `gh api …/pulls/<number>/merge`.
- The release merge can still leave `main` with release metadata that later merges outdated. The next main check reports it, and the next release refreshes it.
- **This limit deadlocked v0.86.0 on 2026-12-05.** Decision 3 kept #1153's candidate from `eab00acb1` while #1203 and #1204 landed. Its merge, `8b7418d15`, failed `release_artifact_mismatch` and the direct-main release completion check. The next main check did not just report the drift: it held the metadata `exact` until the tag existed, and it failed. Preparation runs only after a passing main check, so decision 4 never tagged. Sena created annotated tag `8bc81ab5f` at the preparation commit `c48b5e43c` by hand, after `check-release-ci --full --prepared` reported ready on run 47498164630. [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) removes both causes. Decision 4 runs the tag step after a main check that did not pass. Decision 3 merges a release pull request only when its head contains `main`.

## Verification

- `scripts/release/test/ci-release-admission.test.mjs`: a contained revision is admitted after `main` moved with three requests and one containment read; a revision `main` does not contain is refused before any request; a Git failure throws; a dispatched run admits only a prepared tag with full coverage.
- `scripts/release/test/release-preparation-workflow.test.mjs`: an open candidate whose parent `main` contains is kept and its verification ensured; a late run from an older source keeps a newer candidate, even a failed one; a newer source refreshes a candidate whose Code quality or release matrix failed; a dispatch, a parent `main` lacks, or a conflict refreshes it; candidate publication never asks admission again; a source that a release merged after prepares nothing and passes with a notice, and an unreadable version stops the run. `scripts/release/test/ade-release-preparation-workflow.test.mjs` covers the same skip for the ADE.
- `scripts/release/test/reconcile-release-tag.test.mjs`: an untagged version is tagged at the bot's preparation of that version after that commit's own admission, even when someone edited the notes after it, and main returns to the source; an untagged version no preparation sets fails visibly; a tag on another commit or a failed admission tags nothing.
- `scripts/release/test/ade-release-workflow.test.mjs`: with a real repository, neither a later ADE intent nor a later edit of the notes moves the tag off the preparation commit, and a version no preparation sets fails.
- `scripts/quality/test/code-quality-workflow.test.mjs`: the three main checks group a push by its commit and never cancel it.
- `apps/cli/test/gh-pr-merge-release-held.test.ts`: a merge is refused between a release merge and its tag, including one merged after the checkout's last fetch, and runs once a tag pushed after that fetch exists; a base that cannot be fetched refuses as unreadable; an open release pull request alone, a repository without the workflows, and a `--repo` of another repository let it run; `--repo`, `-R`, and `--repo=` of the same repository are refused; the attempt is recorded, and an unwritable record is named.

## Rollout

1. This ADR, reviewed by Bora (Sena).
2. Decisions 1 to 4 in one pull request of workflow and release script changes (Sena).
3. Decision 5 in the CLI, released as a `minor` change in the next batched release (Sena).
4. Over the next release cycle, count cancelled main checks (expected 0), preparation skips caused by a moved `main` (expected 0), the time of reused and full main checks, and how long pull request checks wait for a runner, for ADR-0704's up-to-date measurement.
