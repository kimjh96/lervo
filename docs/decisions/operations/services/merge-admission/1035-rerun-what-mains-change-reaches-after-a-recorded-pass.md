# ADR-1035: Rerun what main's change reaches after a recorded pass

Status: `accepted`
Decision date: 2026-12-27
Amended by: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md) (Consequences: a held head that passed before waits for a landing instead of a rerun of its own), [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (until ADR-1231), [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
Amends: [ADR-0807](../continuous-integration/0807-keep-a-held-heads-rerun-on-its-own-selection.md) (decisions 1 and 2), [ADR-0786](../continuous-integration/0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md) (decision 3: what a rerun verifies), [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 1: what a rerun after a pass selects)
Related: [ADR-0800](../continuous-integration/0800-verify-the-ade-inside-the-required-check.md), [ADR-0889](../continuous-integration/0889-hold-only-the-pull-requests-a-list-entry-names.md), [ADR-0971](../continuous-integration/0971-rerun-a-few-held-heads-at-a-time.md), [ADR-0997](../continuous-integration/0997-let-a-stale-run-of-a-passed-head-give-way.md), [ADR-0522](../0522-reuse-ci-verification-for-identical-content.md), `pli_e3f7bf5e10247b040ec8530f`

## Context

A push to `main` holds each open pull request it can turn red, and the sweep reruns the held heads two at a time (ADR-0786, ADR-0971). ADR-0807 kept each of those reruns on the head's whole selection, because a replay on 2026-12-08 found that narrowing would save 11.7% at best. It named the ways to reopen that decision, each with a fresh replay.

The cost has grown since. In the 24 hours to 2026-12-27T09:20Z:

- 118 pull requests merged after 494 Code quality attempts: a median of 3 each, 9 at the 90th percentile, and 21 at most.
- The time from opening to merging had a median of 3.4 hours and a 90th percentile of 14.6 hours.
- `main` received 85 pushes. Nineteen changed a shared input, so each of them held every open pull request.
- At 09:46Z, 22 of the 31 open pull requests that were not drafts were held.

We replayed 215 reruns from three days, each of a head that an earlier attempt had already passed. Their own selections come to 168.1 full suites of recorded test time. Most of what `main` changed could not affect most of those tests: a workflow file is read by tests in three `scripts/` directories, and a check in `scripts/quality/` by the tests that name it.

ADR-0807 also objected that no attempt recorded the base it tested, so the base would have to be estimated. The plan now fixes one tested base for the whole run, and GitHub keeps the steps of every attempt, so the run can record it.

## Decision

1. **A pass records the base it was tested on.** The verification job ends a passed pull request run with a step named `Passed on base: <commit>`. The commit is the plan's `testedBase`. A failed, cancelled, or superseded attempt skips the step.
2. **A rerun reads the newest pass among its earlier attempts.** The plan reads the jobs of up to ten earlier attempts, newest first. It takes the base only from a verification job that succeeded. It estimates nothing.
3. **After a pass, a rerun runs the tests that both sides select.** One side is the pull request's own selection on the new `main`. The other is what `main` changed since the recorded base and that also reaches this pull request: the shared inputs, and the paths both changed. `scripts/quality` always runs, and so do the files that failed on a red `main`.
4. **A changed check is followed to its users.** For a file in `scripts/quality/`, the plan follows the code that names it.
   - A test file outside the directory runs by itself, and a test helper runs its unit.
   - Any other code outside the directory counts as changed.
   - Workflows and `eslint.config.js` select the units whose tests read them.
   - A file that runs the tests, such as the Vitest configuration, keeps the whole own selection.
5. **The ADE jobs run again only when `main` changed something they read** and the pull request needs them. When both sides changed the ADE, its own tests run too.
6. **Any doubt keeps the whole own selection.** The plan writes the reason as `mainSincePass`:

   | Value                     | Meaning                                                   |
   | ------------------------- | --------------------------------------------------------- |
   | `read`                    | `main`'s changes since the pass were read                 |
   | `no_earlier_pass`         | No earlier attempt recorded a pass, or none could be read |
   | `base_unknown`            | The tested base of this run is unknown                    |
   | `same_base`               | The pass was on this same `main`                          |
   | `passed_base_not_on_main` | The recorded base is not an ancestor of the new one       |
   | `merge_base_moved`        | `main` now holds some of the head's own commits           |
   | `main_changes_unread`     | Git could not compare the two bases                       |

   When GitHub refuses the read, the plan also prints `ci_passed_base_unread` with the refusal.

## Why a narrowed pass holds

A test that passed on the merge with the old `main` can answer differently on the merge with the new one only if `main`'s change affects it. If the pull request does not affect that test, its answer is `main`'s own, which `main`'s full suite judges. So only the tests in both selections can newly fail because of the combination. The same argument applies to each further rerun, because each recorded pass covers what the ones before it did.

The argument needs the two merges to differ only by what `main` changed. That holds while both bases have the same merge base with the head, which the plan checks.

One risk stays as ADR-0786 accepted it. A change of `main` that does not hold a pull request, such as one to a package it only depends on, is not a reason to rerun its tests. Before this decision, a rerun caused by something else could catch such a break by chance. Now `main`'s full suite after the merge catches it, and the main guard acts on it.

## Consequences

- **Fewer tests in a rerun.** In the replay, the 215 reruns fall from 168.1 to 87.0 full suites of test time (48% less), and 116 of them need less than 12% of the tests. In 9 of them the merge base had moved, so they keep their own selection.
- **Little change for the ADE jobs.** They run in 124 of the 215 reruns instead of 125.
- **Every held head is still rerun, and no check is removed.** Lint, types, documentation, and the merge with the new `main` are checked in full. Six test shards still start, so their setup time stays.
- **Fewer reusable receipts.** A narrowed rerun publishes no full-suite receipt (ADR-0522). When the pull request's own selection was the full suite, `main` cannot reuse that rerun and tests the merge itself.
- **Runs that started before this change stay as they are.** GitHub reruns a run with the workflow definition it started with. Such a run records no base and gives the plan no token, so it verifies its whole selection.
- **The reader list can grow stale.** The ledgers of five `main` runs, 12,058 test file records, gave the readers of workflows and `eslint.config.js`. A new test outside those units that reads a workflow must be added to `SHARED_INPUT_READERS`.

## Verification

- `scripts/quality/test/ci-rerun-scope.test.mjs`, `ci-main-reach.test.mjs`, `ci-script-users.test.mjs`, and `ci-passed-base.test.mjs` cover the decisions. `ci-plan.test.mjs` runs the plan step against a local GitHub double for each `mainSincePass` value, a refused read, and a red `main`.
- `code-quality-workflow.test.mjs` pins the step's name, its condition, and the plan's token.
- The replay used the same code. Every reader of a `scripts/quality/` file that those ledgers recorded outside the directory was selected.
- One day after the merge, a merged pull request had a median of 2 attempts instead of 3, and attempts after a pass went from 93 to 22. The time from opening to merge grew from a median of 3.4 to 6.4 hours. The landing queue of ADR-1047 merged during the same day, so the effect of this decision alone is unknown. The [CI roadmap](../../../../roadmap/operations/ci-cost-and-duration.md) has the table.
