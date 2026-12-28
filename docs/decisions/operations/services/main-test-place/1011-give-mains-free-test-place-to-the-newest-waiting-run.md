# ADR-1011: Give main's free test place to the newest waiting run

Status: `superseded`
Decision date: 2026-12-27
Superseded by: [ADR-1044](1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (one run at a time leaves no test place to give)
Amends: [ADR-0983](0983-keep-one-main-run-testing-while-merges-continue.md), decisions 1, 2 and 5; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The main guard"
Amended by: [ADR-1024](1024-leave-mains-tests-to-any-newer-run-that-checks-as-much.md) (decision 4)
Amended by: [ADR-1037](1037-leave-a-main-runs-build-and-ade-checks-to-a-newer-run-at-its-plan.md) (decision 1)
Related: [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), [ADR-0712](../continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md), `pli_2f37387bcc0882d2c1bebcc2`, `pli_98740582404d483f985a614c`

## Context

ADR-0983 keeps one overtaken `main` run testing. When that run ends, the next push to finish its build takes the place. Builds wait for runners in the order they were pushed, so the next one is normally the oldest that is still waiting. On 2026-12-26 a push waited one to two hours for its build. The place then went to a commit that old, and the newer commits waited for another whole suite.

At 16:49Z that day, six `main` runs without `4da2b561a` stood in front of the run that a release needed. They were cancelled by hand, because any of them would have taken the place first.

The same runs showed a second loss. An older run kept the place until its last job ended, although its tests were over. `CI verification` and two bookkeeping jobs ended 26 to 68 minutes after the last shard in the six runs that passed between 2026-12-25 22:00Z and 2026-12-26 15:30Z. Pushes whose builds ended in that time left their tests out for a run that tested nothing any more.

## Decision

1. **A free place is promised to the newest run that was waiting for its build when the place came free.** An older push whose build ends first leaves its tests to that run. The promised run has to check at least as much as the push that leaves: its own change runs the full suite, and the distribution checks when the push needs them. A run that has failed, was cancelled, or has already left its tests out is passed over for the next newest.
2. **The moment is fixed, so the promise does not move.** Runs pushed after the place came free are not considered. However fast merges come, the promised run finds no newer candidate when its own build ends, and it tests. If it cannot, the next newest is found by the same rule, and a push that finds none tests. A newer run whose build ends before the promised one also tests; it holds the promised run's commit.
3. **An older run gives the place back when its last shard ends, or at its first failure.** Its remaining jobs do not hold it. A newer run whose shards passed still counts, because it holds this push's commit.
4. **A promise counts also when `main`'s head would not test.** A documentation-only head still makes a push test when no newer run is promised the place.
5. **The rule reads one page.** It asks for the newest 30 `main` push runs and for the jobs of each at most once. Ended runs are read newest first, only when a newer run waits, and only back to the last one that tested. If none on the page tested, the push tests. A failed read runs the tests, as before.

## Alternatives

- **Leave the place to any newer waiting run.** Each run would find a newer one when its build ends. That is the chain without an end that ADR-0983 removed.
- **A GitHub concurrency group.** A group keeps the newest pending member, but GitHub cancels the others whole. A documentation-only push would then cancel the code push before it, and no run would test that code. The shards alone can only share a group through a reusable workflow, which renames the jobs that release admission and the guard read.
- **End only the hold of the bookkeeping jobs (decision 3 alone).** The replay reaches the same number of merges with 16 suites instead of 11.

## Consequences

A replay applied both rules to the recorded build ends of 57 `main` push runs from 2026-12-25 21:24Z to 2026-12-26 16:00Z, 56 of which changed code. Times are in minutes from the merge to the end of the first passed run that holds it.

| Rule             | Suites | Merges in no passed run | Median | 90th percentile | Longest | Longest time between passes |
| ---------------- | ------ | ----------------------- | ------ | --------------- | ------- | --------------------------- |
| ADR-0983         | 10     | 8                       | 229    | 321             | 384     | 171                         |
| Decision 3 alone | 16     | 4                       | 223    | 310             | 340     | 172                         |
| Decisions 1 to 4 | 11     | 4                       | 225    | 298             | 311     | 218                         |

- **The longest waits shorten; the median barely moves.** Most of a merge's wait is the runner queue, which this decision does not change (`pli_98740582404d483f985a614c`).
- **Passes can lie further apart.** The place stays empty until the promised build ends: 218 minutes at most in the replay instead of 171. The pass that follows covers more.
- **Where the queue is short, nothing changes.** For the 85 runs from 2026-12-24 12:00Z to 2026-12-25 10:00Z both rules give a median of 24 minutes and a 90th percentile of 33.
- **The replay has limits.** A run that did not test gets the test time of the nearest run that did, and the queue does not react to more or fewer suites. It ignores the distribution condition.
- **Nobody cancels `main` runs by hand for a release any more.** The newest waiting commit gets the place without it.

## Verification

The rule is `scripts/quality/lib/ci-main-test-progress.mjs`; the gate that applies it is `scripts/quality/lib/ci-supersede-gate.mjs`.

- `scripts/quality/test/ci-supersede-gate.test.mjs`: the place goes to exactly one of several waiting runs while merges continue; a run merged after the place came free, an older run, a failed, cancelled or already superseded run, and one that checks less are not promised it; an older run's place is free from its last shard's end and a failed run's from its first failure; the number of requests is bounded.
- After it merges, the first 10 `main` runs that test are compared with the waiting runs at that time, and the times above are measured again over a period of similar load. Until then no improvement is claimed.
