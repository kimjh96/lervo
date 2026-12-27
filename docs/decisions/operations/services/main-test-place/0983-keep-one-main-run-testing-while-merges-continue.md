# ADR-0983: Keep one main run testing while merges continue

Status: `superseded`
Decision date: 2026-12-26
Superseded by: [ADR-1044](1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (GitHub drops an overtaken waiting run before it starts a job, so no superseded run starts an ADE, lint, or SBOM job or needs a runner to end)
Amends: [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), decision 1; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The main guard"
Amends: [ADR-0712](../continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 1)
Amends: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (every push to main ran the full suite or reused its receipt)
Amended by: [ADR-1011](1011-give-mains-free-test-place-to-the-newest-waiting-run.md) (decisions 1, 2 and 5)
Amended by: [ADR-1024](1024-leave-mains-tests-to-any-newer-run-that-checks-as-much.md) (decisions 1 and 5)
Amended by: [ADR-1037](1037-leave-a-main-runs-build-and-ade-checks-to-a-newer-run-at-its-plan.md) (decision 1)
Related: [ADR-0712](../continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md), [ADR-0767](../continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md), [ADR-0718](../continuous-integration/0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), `pli_b93b362fd2ac36558b8df84a`, `pli_98740582404d483f985a614c`

## Context

A release candidate is prepared only from a `main` push run that passed (ADR-0712, decision 2). Under ADR-0741, a push that is no longer `main`'s head when its build ends leaves its tests to the newer head. The newer head's run applies the same rule. When merges come faster than a run gets from its push to its build, every run is superseded and none tests.

Measured on 2026-12-25 between 18:00Z and 23:10Z:

- **15 of 24 `main` push runs were superseded and 3 passed.** The last commit that passed, `556314e00`, was pushed at 19:55Z.
- **4 of the 8 merges with CLI release intent were in no passed run by the end.** #2444 and #2448 were two of them. The candidate that carries them could not be prepared.
- **The decision itself waited for a runner.** It was a job of its own between the build and the shards. Its verdict came 6 minutes after the build at the median and 22.6 minutes at most.

ADR-0741 relies on a later head testing the commit that a push left out. Nothing in it guarantees that a later head gets to its tests.

## Decision

1. **A push leaves its tests out only while another `main` run carries them.** The conditions of ADR-0741 stay: the newer head runs the full suite, and the distribution checks when this run needs them. One is added. Another `main` push run must have its test shards queued or running with no job failed, or a newer one must have passed with its shards. Otherwise this push runs its tests.
2. **An older testing run counts.** Its pass does not hold this push's commit, but it holds a place. When it ends, the next push to finish its build finds no run testing, and tests. So `main` normally has one overtaken run testing beside its head's, however fast merges come. Asking for a newer run instead would start a suite for almost every push, which is what ADR-0741 removed.
3. **A testing run with a failed job does not count.** It cannot pass, so it would hold the place for nothing.
4. **The build job decides, in its last step.** No job waits for a runner between the build and the shards. The step may not fail the build that has just passed: an error or 3 minutes without an answer leaves no output, and the tests run.
5. **GitHub is asked last.** Git answers the conditions of ADR-0741 first, so a push that is the head asks nothing. A push that could leave its tests out makes one request for the newest 30 `main` push runs, and one for each unfinished or newer passed run until one counts. A read that fails runs the tests (`main_runs_unreadable`).

The rule has no tuned time or count. Whether one more suite runs depends only on whether one is running.

## Alternatives

- **Stop merging until a run passes.** ADR-0767 removed merge holds, and the queue would only move to pull requests.
- **Prepare a candidate from a run that did not test.** That removes a check.
- **Let every push finish.** ADR-0712 did so, and ADR-0741 measured 2,481 test job-minutes in a day for it.
- **Make every nth push, or one push in a fixed time, finish.** The right number changes with the queue. The state of the runs is known, so the rule reads it.

## Consequences

- **More suites run.** Replaying the same runs under decisions 1 to 3 adds 9 suites to 47 passes on 2026-12-24, 13 to 41 on 2026-12-25 up to 23:10Z, and 4 to 3 after 18:00Z that day. In that last period 1 of the 8 merges is left in no passed run instead of 4. The replay gives an added run the duration of the nearest runs that tested, and does not model the longer queue its six shards cause. It does not count what decision 4 saves.
- **Merges that already reached a pass soon do not reach it sooner.** On 2026-12-25 the median stays about 30 minutes and the 90th percentile stays 183. The rule removes the case without an end, not the queue. The queue is `pli_98740582404d483f985a614c`.
- **Two pushes can both test.** If their builds end in the same seconds, neither sees the other's shards. That costs one suite.
- **An overtaken run can fail.** The main guard already reads such a run: a failure on an older commit marks or moves the red mark as before.

## Verification

- `ci-supersede-gate.test.mjs`: no other run with tests, and a failed GitHub read, run the tests; a head that would not test this code is settled without a request; queued and running shards count in an older and a newer run; the run itself, a run before its shards, a run with a failed job, an older pass, and a documentation-only pass do not.
- `code-quality-workflow.test.mjs`: the build job decides last, only on a `main` push, with a checkout even when the build is reused; its failure cannot fail the job; the shards, the distribution checks, the cancel, and the receipt read its output.
- After it merges, the time from a merge with CLI release intent to the first passed `main` run and to the first candidate that hold it is measured with the same script over a period with as many merges, and reported on `pli_b93b362fd2ac36558b8df84a`. Until then no improvement is claimed.
