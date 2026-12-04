# ADR-0712: Release from a verified commit and never cancel a main check

Status: `proposed`
Decision date: 2026-12-04
Amends: [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md) (rollout step 4: release preparation and main checks), [ADR-0615](../../../release/packaging/0615-version-the-ade-apart-from-the-cli.md) (the ADE tag names the preparation commit), [ADR-0686](../../../knowledge/maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md) (intent merged before the tag no longer leaves a version untagged; agent merges read the same signals)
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

- the candidate's parent is a commit that `main` contains;
- GitHub does not report the pull request as conflicting;
- the run is not a `workflow_dispatch`.

Intent merged after preparation waits for the next release, as batching asks (`rule_4506ba89347d1c01582d2042`). A dispatched run refreshes the candidate from the newest verified commit.

### 4. A release tag names its preparation commit

After the candidate step, every admitted reconcile looks for a released version without a tag, from its verified source commit.

- **CLI.** The preparation commit is the last commit on `main` to change `.changes/current-release.md`, and it must be `lervo-release[bot]`'s `chore(cli): prepare release`. If its version has no `v<version>` tag, the tag needs that commit's dispatched Code quality run to have passed with full coverage and exact release metadata. The tag is created there, and the CLI release matrix runs for it. A version whose tag names another commit is left alone, and a tag already on the preparation only restarts a matrix that never started.
- **ADE.** The ADE release workflow tags the commit that last changed `.changes/ade/current-release.md`, not the pushed head. Preparation consumed every ADE intent there, so a later intent no longer stops the tag.

Before this, `main` had to be up to date with the release pull request, so the release merge's tree equalled its preparation commit's. The tagged bytes are the bytes that were verified, now even when `main` moved. A cancelled check on the release merge, or intent merged after it, no longer blocks the tag.

`evaluateReleaseCi` accepts a run off `main` only for this tag: the event is `workflow_dispatch`, full coverage is required, the run is exact for the revision, and `main` contains it. The branch is the release candidate's or, for a release prepared inside a feature pull request (ADR-0564), that pull request's. Everything else still needs a push run on `main`.

### 5. While a release is in flight, an agent's merge into `main` is refused

The provider's pre-tool hook refuses an agent session's `gh pr merge` while a CLI release is in flight, and records the attempt, as ADR-0704 step 2 records `git_push_verify_skipped`. It reads the signals that already hold knowledge publication merges (ADR-0686) with `readKnowledgePublicationReleaseHold`, so Lervo defines no second rule and nobody opens a window by hand:

1. a preparation commit on the fetched base that no `v*` tag contains, read from local Git;
2. an open pull request from `lervo/release-cli`;
3. an open pull request labelled `release`.

The hook reads them only for a `gh pr merge` call, within 5 seconds. A merge that names the number of a signal 2 or 3 pull request runs, so the release pull request itself still merges. Any other merge is refused while a signal holds.

- **Unreadable signals.** A signal that cannot be read in time, or `release_unreadable`, refuses the merge and names the reason, since a merge cannot be undone and the agent can try again (`rule_71ba2fb394f82b0827829cd2`).
- **Attempt record.** `.lervo/state/knowledge/gh-pr-merge-release-held.json` under the evidence root, the newest 32 attempts of the last day. Each holds `at`, `provider`, `sessionDigest` (sha256 of the provider session), `agentId` or null, `pullRequest` (the named number or null), and `reason` (`release_in_flight` or `release_unreadable`). It holds no command text, title, or branch.
- **Attention.** `gh_pr_merge_release_held` shows each attempt for a day.
- **Failure meaning.** A record that cannot be written in time is named in the refusal; the refusal stands.

The hook cannot see a merge from GitHub's web interface or from a session without Lervo's hooks. With decisions 2 to 4 a merge no longer restarts or blocks a release. The refusal keeps `main` still while the release pull request merges and its tag is created.

## Consequences

- No merge cancels a main check, and release preparation no longer skips because `main` moved.
- More main checks run to the end. Each one whose tree was not verified on a pull request costs a full suite, about 20 minutes on four Linux shards. The repository is public, so this costs queue time, not money.
- A release ships the bytes of its preparation commit. Commits merged after preparation wait for the next release.
- The tag can name a commit off `main`'s first-parent line, reachable through the release merge.

## Limits

- The refusal covers only sessions whose provider hook runs Lervo.
- The release merge can still leave `main` with release metadata that later merges outdated. The next main check reports it, and the next release refreshes it.

## Verification

- `scripts/release/test/ci-release-admission.test.mjs`: a contained revision is admitted after `main` moved with three requests and one containment read; a revision `main` does not contain is refused before any request; a Git failure throws; a dispatched run admits only a prepared tag with full coverage.
- `scripts/release/test/release-preparation-workflow.test.mjs`: an open candidate whose parent `main` contains is kept and its verification ensured; a dispatch, a parent `main` lacks, or a conflict refreshes it; candidate publication never asks admission again.
- `scripts/release/test/reconcile-release-tag.test.mjs`: an untagged version is tagged at its preparation commit after that commit's own admission, and main returns to the source; no preparation, a tag on another commit, or a failed admission tags nothing.
- `scripts/release/test/ade-release-workflow.test.mjs`: with a real repository, a later ADE intent does not move the tag off the preparation commit.
- `scripts/quality/test/code-quality-workflow.test.mjs`: the three main checks group a push by its commit and never cancel it.
- `apps/cli/test/gh-pr-merge-release-held.test.ts`: a merge is refused while a signal holds unless it names a release pull request, a clear repository lets it run, an unreadable or slow signal refuses with its reason, the attempt is recorded, and an unwritable record is named.

## Rollout

1. This ADR, reviewed by Bora (Sena).
2. Decisions 1 to 4 in one pull request of workflow and release script changes (Sena).
3. Decision 5 in the CLI, released as a `minor` change in the next batched release (Sena).
4. Over the next release cycle, count cancelled main checks (expected 0), preparation skips caused by a moved `main` (expected 0), and the time of reused and full main checks, for ADR-0704's up-to-date measurement.
