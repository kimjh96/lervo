# ADR-1024: Leave main's tests to any newer run that checks as much

Status: `superseded`
Decision date: 2026-12-27
Superseded by: [ADR-1044](1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (the next run verifies everything since the last pass)
Amends: [ADR-0983](0983-keep-one-main-run-testing-while-merges-continue.md), decisions 1 and 5; [ADR-1011](1011-give-mains-free-test-place-to-the-newest-waiting-run.md), decision 4; [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), decision 1 (which newer run may carry a push's code); [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The main guard"
Amended by: [ADR-1037](1037-leave-a-main-runs-build-and-ade-checks-to-a-newer-run-at-its-plan.md) (decision 1)
Related: `pli_2f37387bcc0882d2c1bebcc2`, `pli_c455bbb3dc5134b2417329e3`

## Context

While a `main` run holds the place for the tests, a push whose build ends leaves its own tests out only when `main`'s head runs the full suite. The rule looks at the head alone. When the head changes only documentation, every code push below it tests, even if a newer code push is still waiting and will test the same code.

On 2026-12-27 at 03:29Z, `c17435d70` held the place and `5efdd1f5e` waited for its build. The head was `051ce6fca`, a documentation change. The builds of `c32b19e87` and `47b6a75a3` ended, and both gates printed `head_runs_no_tests`. Two suites of six shards started for commits that `5efdd1f5e` contains. At 03:49Z they used 9 of the 20 runners. When the build of `5efdd1f5e` ended at 03:38Z, its gate left its own tests out, so the newest code was the one that did not run.

From 2026-12-26 12:00Z to 2026-12-27 03:40Z, 3 of the 15 `main` pushes that tested did so for this reason. The third is `8f4c8bd51`, at 21:44Z.

## Decision

1. **While the place is held, any newer run that checks as much carries a push's code.** The head is no longer the only candidate. The newer run is testing, has passed with its shards, or still waits for its build, and none of its jobs has failed. Its own change runs the full suite, and the distribution checks when the push needs them. The gate prints `newer_run_runs_the_checks`.
2. **The other runs are asked for only when the head does not run the checks.** When it does, the first run that holds the place settles the question, as before.
3. **Without such a run, the push tests.** The newest code push under documentation changes finds none, so its code never goes untested.

The rule for a free place (ADR-1011) stays as it is.

## Alternatives

- **Look for the newest code commit with Git instead of the runs.** Git does not know whether that commit's run has failed or was cancelled. A push would leave its tests to a run that never tests.
- **Order two builds that end together.** The two pushes decided within two seconds, but neither missed the other's shards: each had already decided from the head alone.

## Consequences

- **The recorded decisions change where intended.** The rule was replayed on the runs and jobs as they stood at each of the 19 gate moments in that period. The 3 pushes above leave their tests out. Two more differ, `97a917dca` and `7c6569ab1`, only because their gates still ran without ADR-1011. The other 14 are the same.
- **The newest code tests sooner.** Replayed without the shards of `c32b19e87` and `47b6a75a3`, `5efdd1f5e` tests at 03:38Z. The replay does not model how the freed runners would move later builds.
- **A push can wait on a run that fails later.** The same is true of a head today. The main guard then searches the commits that were left out (ADR-0741).
- **A few more requests.** Under a documentation head, the gate reads the jobs of every unfinished run on the page instead of stopping at the first that tests.
- **Two builds that end in the same seconds can still both test** when the place is free, as ADR-0983 accepts.

## Verification

- `scripts/quality/test/ci-supersede-gate.test.mjs`: under a head that would not test, a newer run that waits, tests, or has passed carries the push; an older run, one that checks less, and one that has failed, was cancelled, or left its tests out does not; of several waiting code pushes, the newest tests; the other runs are asked for only when the head does not run the checks.
- After it merges, the runners used by `main` suites of overtaken commits and the queue time of core pull requests are measured with the same script over 6 busy hours before and after, and reported on `pli_c455bbb3dc5134b2417329e3`. Until then no improvement is claimed.
