# ADR-1037: Leave a main run's build and ADE checks to a newer run at its plan

Status: `superseded`
Decision date: 2026-12-27
Superseded by: [ADR-1044](1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (an overtaken push leaves before its plan)
Amends: [ADR-0983](0983-keep-one-main-run-testing-while-merges-continue.md), decision 1; [ADR-1011](1011-give-mains-free-test-place-to-the-newest-waiting-run.md), decision 1; [ADR-1024](1024-leave-mains-tests-to-any-newer-run-that-checks-as-much.md), decision 1; [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), decision 1 (when a push is asked, and what it leaves out); [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The main guard"
Related: [ADR-0800](../continuous-integration/0800-verify-the-ade-inside-the-required-check.md), `pli_b93b362fd2ac36558b8df84a`

## Context

A release candidate needs a `main` commit whose whole run passed. While merges keep coming, that takes hours. The time from a merge to the end of the first passed `main` run that contains it had a median of 21 to 43 minutes from 2026-12-23 to the morning of 2026-12-25. For merges from 2026-12-25 12:00Z to 2026-12-26 24:00Z the medians of the 3-hour bins were 114 to 357 minutes. They were 48 and 74 minutes in the quiet night after it, and 220 minutes again for merges from 2026-12-27 06:00Z.

`main` is short of runners, not of decisions. In busy hours a job of a `main` push waited a median of 40 to 66 minutes for one of the 20 runners. An overtaken push decided only at the end of its build whether a newer run carries its tests. By then it had already queued its build, the native runtime, and every ADE job. In the 24 hours before 2026-12-27 12:00Z, 42 overtaken runs left later without testing. After their plans they had queued 349 jobs and used 860 runner minutes, lint included. Those jobs stood in the same queue as the run that would test.

## Decision

1. **A `main` push asks at the end of its plan, and again at the end of its build.** Both moments run `scripts/quality/ci-supersede-gate.mjs` with the same rules. A run that leaves at its plan starts neither the build, the native runtime, the ADE jobs, nor the tests. Lint, the commit convention, and the release intent still run for every push, and the run is cancelled only after they pass.
2. **At the plan, a run on its way to its tests also holds the place.** Its plan has ended and its build has not. At the end of a build this does not count, so a run that has built never gives way to one that is still building.
3. **The newer run must also run the ADE jobs when this one needs them.** Otherwise the gate prints `head_skips_ade` and the run goes on. This holds at both moments. Before, a run cancelled at the end of its build could take unfinished ADE jobs with it although the newer commit ran none.
4. **The receipt says where the run left.** A run that left at its plan must have skipped its build, and one that left at its build must have passed it. Anything else fails the verification.

A failed read, or an unknown moment, runs every check. Release preparations, dispatched runs, and scheduled runs are never left out, as before.

## Why one run always finishes

- `main`'s head never leaves at its plan, and a push leaves only for a newer run that checks at least as much. Following those runs upward always ends at a run that goes on.
- A run that has built gives way only to a run that is testing or passed, or to the one ADR-1011 promised the place. Later merges add neither.
- Under a documentation head, the newest code push finds no newer run and goes on.

## Alternatives

- **Let a built run give way to a newer builder.** Each merge would bump the run before it, and none would test while merges continue.
- **Skip lint too.** Each push would lose its own lint, commit convention, and release intent checks. Those took 397 of the runner minutes of `main` in the day measured, against 1,590 for the tests.
- **Buy more runners.** GitHub Pro raises the limit from 20 to 40. That is the owner's choice (`pli_20d2cd9b6ac52e5dd64c98f5`) and this decision does not depend on it.
- **Hold merges until a run passes.** ADR-0767 rejects it.

## Consequences

- **Fewer jobs are queued.** The rule was replayed on the 78 code pushes from 2026-12-26 12:00Z to 2026-12-27 12:00Z. 29 finished runs that did not test would have left at their plans. That is 232 jobs and 342 runner minutes, lint not counted.
- **Fewer runs of `main` finish.** 9 runs that did pass would also have left, with 102 jobs and 803 runner minutes, because a newer run carried their code. A merge that one of them covered first would wait for that newer run. The replay does not model how early the freed runners would start it, so it does not show that candidates come sooner.
- **Red is found by a search more often.** The main guard searches the commits that were left out (ADR-0741).
- **A few more requests.** Each code push reads the run list, and the jobs of some unfinished runs, once more.
- **For a few seconds a run that left can look as if it goes on,** until GitHub lists its build as skipped. A push that leaves for it in that time is still carried, by the run that one left for.

## Verification

- `scripts/quality/test/ci-supersede-gate.test.mjs`: at the plan a run on its way to its tests carries an older push, and at the end of a build it does not; of 12 pushes that plan while one builds, that one goes on to its tests; a head that skips the ADE jobs carries no push that needs them; an unknown moment runs the checks.
- `scripts/quality/test/code-quality-workflow.test.mjs` and `ci-verification-plan.test.mjs`: after a plan that left, only lint starts; the receipt refuses a run that left at its plan and still built.
- After it merges, the time from a merge to the first passed `main` run is measured with the same script over busy hours before and after, and reported on `pli_b93b362fd2ac36558b8df84a`. Until then no improvement is claimed.
