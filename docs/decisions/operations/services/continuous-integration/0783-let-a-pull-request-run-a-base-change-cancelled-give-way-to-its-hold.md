# ADR-0783: Let a pull request run a base change cancelled give way to its hold

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-1033](../run-recovery/1033-start-a-run-without-waiting-for-the-one-it-replaces.md) (decision 1: the base-change run's plan job cancels the older run; they share no concurrency group)
Amended by: [ADR-1044](../main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md)
Amends: [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The base change's verdict is the required check"
Related: [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), [ADR-0746](0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md), `pli_b9cb967625e1dcc96906b27f`

## Context

`code-quality-base-change.yml` verifies a pull request again when its base changes. It calls Code quality in the pull request's concurrency group, so it cancels a Code quality run still in progress on the same head. Its `hold` job then opens the required check, `CI verification (lervo-ci-v1)`, on that head, and `settle` completes it with the new base's verdict.

- **What happened.** On 2026-12-08 the base of #1451 changed while its Code quality run 48022907927 was testing head `aff968faa`. The base-change run 48028235329 cancelled three test shards between 09:19:38 and 09:19:54. The cancelled run's `CI verification (lervo-ci-v1)` job runs under `always()`, so it still ran and failed at 09:22:52, because its tests were cancelled. `hold` opened the check run of the same name at 09:22:59, and `settle` later passed it.
- **Why the pull request stayed blocked.** GitHub requires a required check from every suite that reports it. The head carried a passed check run from the base change and a failed job from the cancelled run, and both counted as required, so the status rollup was `FAILURE` and the pull request was `BLOCKED`. Only a push or a rerun of the cancelled run cleared it.
- **What the earlier design covered.** #1335 on 2026-12-06 showed `hold` and `settle` admitting a merge with no push, but its pull request run had already finished before the base changed. Nothing covered a pull request run that the base change itself cancelled.
- **The release wait counted the same failure.** `wait-release.sh pr` counted every `cancel` bucket as a failure, so a head whose cancelled run gave way would still fail the wait on that run's cancelled shards.

## Decision

1. **A cancelled pull request run waits for the hold.** In the verification job, `ci-result.mjs` checks a `pull_request` run whose aggregate failed. It continues only when no job it needs failed, its plan and lint did not fail or skip, and at least one of its jobs was cancelled. `needs` reports the test matrix as one result, so it then reads the run's own jobs and stops when any of them, such as one test shard, concluded `failure`, or when the list does not show every job. It then reads the `code-quality-base-change.yml` runs of the same head. Only runs that name this pull request in `pull_requests` and were created at or after this run started count, and never this run itself. A base change joins the concurrency group of its own pull request, so only that pull request's base change cancels this run; another pull request on the same head has its own base. It waits until one of them has completed its `Hold the required check for the new base` job with `success`, for up to 10 minutes, polling every 20 seconds.
2. **A held run gives way.** When the hold succeeded, the run records `status: superseded` and `supersededBy: base_change` in its receipt, writes `superseded-by=base_change` to its outputs, and ends its verification job with success. A step named `Superseded: a base change verifies this head` says why. The required check then waits only on the base-change verdict, which `settle` publishes. A run superseded by a newer `main` commit (ADR-0741) now writes `superseded-by=main_head`.
3. **Everything else still fails.** A failed plan or lint, a failed job or test shard, even beside a cancelled one, a hold that failed, was cancelled, or was skipped by a title edit, no base-change run of this pull request, a hold still open after 10 minutes, an invalid head SHA or pull request number, and any API read that fails or takes longer than 30 seconds all keep the run `failed`. A read failure also prints a `::warning::` with its reason.
4. **The release wait leaves out judged cancels.** `wait-release.sh pr` reads `name,bucket,link` from `gh pr checks`. When the `CI verification (lervo-ci-v1)` job of an Actions run passed, the wait leaves out the cancelled checks whose link names that same run, because that verification already judged them. A cancel from any other run, or one without an Actions run link, still fails the head. The base-change hold is created through the API, so its link names a check run, not an Actions run, and it judges nothing.

## Consequences

- **The required check reaches a verdict without a push.** A pull request whose run a base change cancelled becomes mergeable once the base-change verdict passes. When that verdict fails, the pull request stays blocked, as before.
- **The pull request may show `UNSTABLE`, not `CLEAN`.** The cancelled run's shards and other jobs keep their `cancelled` conclusions. They are not required, so GitHub admits the merge, but it may report the merge state as unstable.
- **The verification job of a cancelled pull request run takes longer.** It can wait up to 10 minutes, so its timeout grows from 5 to 15 minutes. Runs that are not cancelled pull request runs read nothing and wait for nothing.
- **API use stays small.** Waiting costs one read of the run's jobs, one read of the run, one list of base-change runs per poll, and one jobs read for each listed run, at most about 30 polls. Only a cancelled pull request run makes these reads, and the job's `GITHUB_TOKEN` pays for them, within the budget ADR-0718 keeps for releases.
- **A real failure on the old base is not hidden.** A run whose own plan, lint, or tests failed keeps its failure, and the hold condition never turns a verdict into a pass.
- **A base change cancelled by a later one gives way too.** `code-quality-base-change.yml` calls Code quality, whose verification job then runs with the caller's run id and `pull_request` event. When a second base change cancels the first, the first run's verification reads the second run's hold and gives way, so `settle` completes the first run's check run as `success`. That is no false pass: the second run's check run of the same name stays required and carries the newer base's verdict.

## Verification

- `scripts/quality/test/ci-base-change-takeover.test.mjs`: which runs are candidates, including a failed test beside cancelled distribution checks; a failed shard and a partial list in the run's own jobs; held, waiting, and none states, including runs that started earlier, the run itself, a title edit, and another pull request's hold on the same head; polling until the hold, the deadline, an own failed shard, and an invalid head or pull request number; and `ci-result.mjs` against a local API for a held run, an unheld one, a failed hold, a refused read, a failed test, a failed test beside cancelled distribution checks, a matrix that `needs` reports cancelled with a failed shard, another pull request's hold, and a push.
- `scripts/quality/test/code-quality-workflow.test.mjs`: both superseded steps, their conditions, the receipt outputs, and the head and pull request number the disposition step reads.
- `scripts/release/test/deploy-release-wait.test.mjs`: the #1451 check list passes the wait, and it still fails when the cancelled run's verification failed, for a cancel from another run, and for a cancel without a run link. The fake `gh` evaluates the script's own `--jq` filter with `jq`.
- Each of thirteen reverted conditions fails a test: the base-change override, counting or dropping every cancel, an earlier base change, the run itself, ignoring a lint failure, allowing a push event, throwing on a read failure, ignoring a failed job in `needs`, skipping the run's own jobs, ignoring the pull request number, accepting a partial jobs list, and accepting an invalid pull request number.

## Rollout

The change takes effect for pull request runs that start after it merges. A pull request blocked this way before then still needs a rerun of its cancelled Code quality run.
