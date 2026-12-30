# ADR-1033: Start a run without waiting for the one it replaces

Status: `accepted`
Decision date: 2026-12-27
Amended by: [ADR-1044](../main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (pushes to `main` share one group, and the gate is gone), [ADR-1120](../test-reuse/1120-reuse-the-ade-verdict-of-identical-inputs-and-end-the-run-of-a-closed-pull-request.md) (the plan job also ends the run of a closed pull request)
Amends: [ADR-0564](../0564-prepare-the-release-inside-the-feature-pull-request.md), "Prepared feature pull request" (a replaced dispatched run posts no status); [ADR-0712](../continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md), decision 1 (how pull request and dispatched runs are cancelled); [ADR-0783](../continuous-integration/0783-let-a-pull-request-run-a-base-change-cancelled-give-way-to-its-hold.md), decision 1 (what cancels the older run); [ADR-0899](../continuous-integration/0899-never-rerun-a-held-head-beside-its-other-verification.md), Context (the shared group); [ADR-1000](../merge-admission/1000-refuse-the-merge-of-a-held-head-with-a-commit-status.md), decisions 2 and 4; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md)
Related: [ADR-0971](../continuous-integration/0971-rerun-a-few-held-heads-at-a-time.md), `pli_9a4733db93febba3cb283af3`

## Context

Code quality and its base-change workflow shared one concurrency group for each pull request, with `cancel-in-progress`. GitHub starts no job of a new run until every job of the cancelled run has ended. Jobs under `always()` still run after a cancel, because they report the result, and each needs a runner first.

- **What happened.** On 2026-12-27 the check of the new ADE candidate (run 52061165303) had no job from 05:11Z to 05:27Z. The closed candidate's cancelled run 52054806290 held the group while its `Report dispatched verification` job waited for a runner from 05:11:42Z to 05:27:06Z. The new plan job was created 12 seconds later.
- **How often.** In the 48 hours to 2026-12-27T09:00Z, 744 runs of the two workflows were read and none was unreadable. 212 of them replaced a live run. They waited for the group for 458 minutes together: 85 waited more than one minute, the 90th percentile was 6.9 minutes, and the longest wait was 22.4 minutes. In the 12 longest, the last job holding the group was a report job waiting for a runner.
- **Two runs waited for each other.** Under ADR-0783 a run that a base change cancelled waits up to 10 minutes for that run's `hold` job. That job could not exist before the cancelled run ended. Run 51881651873 waited from 03:02:15Z to 03:12:36Z, gave up, and failed. The `hold` job was created one second later.

## Decision

**A run takes a concurrency group of its own, and its plan job cancels the runs it replaces.**

- **What is cancelled.** `scripts/quality/ci-older-runs.mjs` runs early in the plan job of a pull request or dispatched run. It cancels each unfinished run of `code-quality.yml` and `code-quality-base-change.yml` that has a lower run identifier, the same event, and the same branch. A pull request run must also name exactly this pull request. A rerun keeps its identifier, so an old run never cancels a newer one.
- **A refused cancel is a warning.** `ci_older_runs_not_cancelled` names the call, and the new run goes on. An older run left alone only uses runners. The step has two minutes.
- **What stays the same.** A push to `main` is never cancelled by another run. Only its own gate cancels it. The daily run keeps its one group. The cancelled run still reports its result.
- **The base-change verdict comes last.** A cancelled Code quality run gives way with a pass, and that pass can now land after the hold. When the base changes twice, the run of the first change publishes a verdict too, and it can end after the second run. `settle` therefore publishes its verdict only after every older run of both workflows on the head has ended. If one has not ended after 45 minutes, it publishes `failure` with `ci_base_change_older_run_unended`. If GitHub refuses the list four times in a row, or at that limit, the code is `ci_base_change_older_runs_unread`.
- **The commit status follows the verdict given last.** `owedGate` used the check run that started last. It now uses the one completed last, and a hold decides a tie. An open hold still makes the status `pending`.
- **A replaced dispatched run leaves the status alone.** `dispatched-status` writes nothing when a newer dispatched run of the same commit exists.

Three alternatives were not taken. A concurrency group on the called job would rename the required checks. Dropping `always()` from the report jobs would lose the cancelled run's result. A separate `workflow_run` report would add a runner wait and a second writer of the status.

## Consequences

- **A new run queues for a runner at once.** It no longer waits for the last job of the run it replaces. It still waits for a free runner.
- **The old run keeps its runners a little longer.** They are freed when the new plan job starts, not when the new run is created.
- **An old pass admits the merge a little longer after a base change.** Until `hold` lands, a run on the old base can still pass, as before. The cancel now waits for the new plan job's runner, so this gap can grow. `hold` does not wait for the cancelled run any more, which shortens it.
- **A cancelled run can ask for one more verification.** In a short race it may open a hold again after the new run settled it. The sweep then reruns the head once. No merge is admitted by this.
- **A late failure can stay on a reopened pull request.** If its cancelled run fails after the new run passed on the same held head, the status can stay `failure` until a rerun or a push.
- **A rerun of an earlier base change can still speak last.** The run of the later change has ended by then, so it cannot wait. Rerun the newest run instead.
- **Runs of a fork end by themselves.** Their token cannot cancel, and GitHub names no pull request for them.
- **Not proved yet:** the wait after this change. The same script reads it on `main` over 48 hours after the merge. The extra runner time of the old runs is not measured either.

## Verification

- `scripts/quality/test/ci-older-runs.test.mjs`: which runs are cancelled, an ended run, and refused calls.
- `scripts/quality/test/code-quality-workflow.test.mjs`: the groups, the permissions, `settle` waiting for an older run of either workflow and failing when it cannot, and a replaced dispatched run.
- `scripts/quality/test/ci-main-moved-gate.test.mjs`: the verdict completed last, the tie, and the open hold.
- 13 conditions, permissions, codes, and orders were each broken in turn, and the tests failed every time.
