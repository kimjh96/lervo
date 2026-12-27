# ADR-1000: Refuse the merge of a held head with a commit status

Status: `accepted`
Decision date: 2026-12-26
Amended by: [ADR-1033](../run-recovery/1033-start-a-run-without-waiting-for-the-one-it-replaces.md) (decision 2: the verdict completed last counts; decision 4: a replaced dispatched run writes no status)
Amends: [ADR-0564](../0564-prepare-the-release-inside-the-feature-pull-request.md), the permissions and the status of `dispatched-status`; [ADR-0786](../continuous-integration/0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decisions 2 and 4; [ADR-0802](../continuous-integration/0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), decision 3; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Related: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0828](../continuous-integration/0828-verify-a-pull-request-on-its-current-base-and-hold-base-changes-no-event-reported.md), [ADR-0997](../continuous-integration/0997-let-a-stale-run-of-a-passed-head-give-way.md), `pli_cdaad07a0530e3e2adb499e4`

## Context

ADR-0786 holds a head by opening a check run with the required name. It assumed that the newest check run of a name decides the merge. It does not.

- **What happened.** Between the merge of #2462 (2026-12-25T21:23:29Z) and 2026-12-26T09:10Z, 42 pull requests merged into `main`. 11 of them had an open hold on their head at that moment, and GitHub accepted the merge.
- **Why.** GitHub evaluates only the latest check suite of each workflow for a required check, and in it the latest check run of a name. A check run that a job creates joins a suite of a workflow on that commit, and the job cannot choose which one. The hold stops counting once that workflow runs on the commit again. A new run brings a newer suite; a rerun keeps the suite and puts newer check runs in it. A pass then admits the merge, whatever the hold says.
- **How sure that is.** GitHub's documentation states that only the latest suite of a workflow counts. The 20 merged heads whose check suites could be compared all fit the rule. A deliberate test on #2532 showed the rerun: a hold blocked the merge, a rerun in the same suite passed beside it, and GitHub called the pull request clean with the hold still open.
- **What a commit status does.** It belongs to a commit and a name, not to a suite. GitHub documents that a check and a commit status of the same required name must both pass. On #2532 a `pending` status beside that newer pass made GitHub refuse the merge with HTTP 405, "Required status check "CI verification (lervo-ci-v1)" is pending", and a `success` status made it clean again.

## Decision

1. **A held head also gets a commit status.** Whoever opens a hold then writes a `pending` status named `CI verification (lervo-ci-v1)` on the head. That is `hold` for a push to `main` or an unreported base change, and the `hold` job of `code-quality-base-change.yml` for a pull request into `main`. The status refuses the merge beside any passing check run.
2. **The holds stay the record.** The status is derived from the check runs of the required name:
   - `pending` while any hold is open;
   - otherwise the verdict of the check run that started last, where anything but `success` is `failure`;
   - nothing for a head that no hold ever named, or whose newest check run still goes on and so refuses the merge itself.
3. **The verification job writes the verdict.** After `settle` completes the holds its tested base contains, it writes `success` or `failure`. A run that was cancelled, gave way, or left a hold open writes nothing.
4. **A pass is checked again after it is written.** A push may hold the head just before `success` overwrites its `pending`. Every writer of `success` therefore reads the check runs again and writes `pending` when a hold is open. A hold is opened before its `pending` is written, so one of the two always sees the other. If `settle` cannot read them, its job fails, and that newest check run refuses the merge. The `dispatched-status` job of Code quality, which reports a dispatched run on the commit it verified, reads them before its write as well: its own check run refuses no merge, so a list it cannot read must leave the status as it was.
5. **The sweep corrects every status.** Each sweep compares the status of each open head with what decision 2 gives and writes only where they differ. It writes the verdict of a base change too: that workflow's `settle` asks for a sweep. A verified head without a status needs none, so it costs no write. A status the sweep cannot read or write is reported as `error` and fails the sweep's run.
6. **A refused status leaves the merge refused.** When GitHub refuses the write in `settle`, the job warns and asks for a sweep. The old `pending` stays until then.

Two alternatives were not taken. Opening the hold again after each new run would race with that run's own pass. A separate required check name would change branch protection, and every head without a hold would then need that check written too.

## Consequences

- **A held head cannot merge on an older pass.** This rests on GitHub's documented rule, on the refused merge of #2532, and on tests with a double.
- **A missed status blocks, never admits.** When a verdict is not written, the head stays blocked until the next sweep, at most about 15 minutes later when GitHub starts the schedule on time.
- **The time before a hold lands stays open.** A push's hold job waits for a runner first, and until it writes, the old pass admits the merge. This decision does not shorten that.
- **More calls.** A hold and a verdict each cost one more write, a pass one more read, and a sweep one list query for each 100 open pull requests or fewer. The first sweep after this lands also writes a status for each head already held.
- **A base-change hold can outlive its run.** Only the `settle` job of `code-quality-base-change.yml` completes it. When that job fails, no sweep reruns it, and the status stays `pending`. Its text then says what settles it: run the failed jobs of the linked run again, or push.
- **Runs older than this decision settle without the status.** GitHub reruns a run with its old workflow definition, whose token may not write statuses. The sweep writes the verdict instead.
- **Only the first 100 check runs of the name are read for a head.** The holds already had this limit. A head beyond it could get a wrong status, and a push to the pull request starts a new head.
- **A person can still write the status by hand.** Anyone who may push can write a commit status of this name. The next sweep corrects it.

## Verification

- `scripts/quality/test/ci-main-moved-gate.test.mjs` covers what each set of check runs owes, a hold that opens while a pass is written, a refused write, and the sweep's reconciliation. `ci-main-moved.test.mjs`, `ci-main-moved-give-way.test.mjs`, and `code-quality-workflow.test.mjs` cover the callers, the base-change workflow, and a dispatched run's status.
- 42 conditions, values, and permissions were each changed in turn, and the tests failed every time.
- On #2532 on 2026-12-26 a workflow made for the test wrote the hold and the statuses, and GitHub refused the merge while the status was `pending`.
- Not shown yet: a `pending` status that this change itself writes on a held pull request, which needs it on `main`.
