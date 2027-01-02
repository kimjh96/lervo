# ADR-1159: Run a pull request's own tests first and leave its dependents to the landing

Status: `accepted`
Decision date: 2026-12-31
Amended by: [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md) (decision 3), [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (until ADR-1231), [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md), [ADR-1226](1226-leave-what-a-pull-requests-change-does-not-hold-to-its-landing.md) (its split held for the choice by proofs too, until ADR-1231)
Amends: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 1: a pull request that a landing verifies again runs no dependents)
Related: `pli_69cd2f65860c5aa5e3718f95`, `pli_11ec38ad8e4ff48ca633b54d`; [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md), [ADR-1120](../test-reuse/1120-reuse-the-ade-verdict-of-identical-inputs-and-end-the-run-of-a-closed-pull-request.md)

## Context

A landing waits for runners longer than it works. On the path that decided their end, the five landings #3141, #3148, #3155, #3166, and #3184 of 2026-12-30 waited 57, 43, 32, 91, and 84 minutes for a runner, and up to 13 more for the closing verification job. They took 81, 72, 68, 115, and 113 minutes from opening to merge. Each stage queues again: the plan, the native reuse, the manifest, and the tests. All checks of the account share 20 runners, first come, first served, and GitHub gives no job priority.

The runners are full because of pull request runs. From 2026-12-29T23:30Z to 2026-12-30T23:30Z the Linux jobs took 27,773 of the 28,800 minutes that 20 runners have. Pull request runs took 21,347 of them, 14,153 for tests alone. ADR-0725 selects every unit that depends on a change, and almost every unit reaches `apps/cli` and `packages/repository-knowledge-runtime`, so the median pull request run selected 52.0 of the suite's 52.6 minutes. Since ADR-1047, a landing then runs the same tests again on the joined result, and only that result merges.

The two days from 2026-12-28T19:00Z and from 2026-12-29T23:30Z had 453 pull request runs, landings not counted. In 34 of them a test failed. The table replays both days with each selection:

| Selection                                     | Test minutes, first day | Test minutes, second day | Failed runs it would have passed |
| --------------------------------------------- | ----------------------- | ------------------------ | -------------------------------- |
| Every dependent (before)                      | 9,627                   | 11,778                   | 0 of 34                          |
| The changed units                             | 4,997                   | 5,801                    | 5 of 34                          |
| The changed units and the products (decision) | 5,846                   | 6,688                    | 2 of 34                          |

Both of those two were tests that ran out of time on a busy runner: a 30-second deadline and a limit of one second. Neither showed a fault of the change.

## Decision

1. **A pull request that a landing verifies again runs the tests of its change, and those of the products it reaches.** These are the changed units, the recorded readers of the changed files, `scripts/quality`, and `apps/ade` and `apps/cli` when the change reaches them. The two products run the packages together, so they notice a break in one first. The plan names this selection `changed_units`.
2. **Whatever merges on its own pass keeps every dependent.** That is a landing, a release candidate, and a revert of the main guard (`mergesItself`), and any pull request whose branch is unknown. No combination reaches `main` through the queue with fewer tests than before.
3. **A full selection stays full.** A change of the test toolchain, the planner, or a file outside the units runs the whole suite on the pull request too, and `main` still runs the whole suite after each merge.

**Failure meaning.** A passing `changed_units` run says nothing about the dependents. The landing says it, and a landing that fails there is halved until the head that causes it is alone.

## Alternatives

Each was replayed on the second day, whose landings then take 42 minutes at the median and 68 at the 90th percentile in the replay, and pull request runs 51 at the median. The replay gives a runner to jobs in the order they came. It is kinder than the day was: the 22 landings really took 53 and 78.

| Change                                                  | Landing, median and p90 | Pull request run, median |
| ------------------------------------------------------- | ----------------------- | ------------------------ |
| This decision                                           | 26 and 36 min           | 20 min                   |
| The short native-reuse job done inside the plan         | 42 and 64               | 48                       |
| At most two test shards of a pull request run at a time | 37 and 58               | 82                       |
| At most 12 runners for all pull request tests           | 25 and 34               | 166                      |
| Landings always first, which GitHub does not offer      | 25 and 29               | 58                       |

Limits only move the wait to the pull requests. Fewer tests shorten both.

## Consequences

- **A break in a dependent is found later.** The author hears of it from the landing, and the other heads of that landing wait for its halves. ADR-1047 counts up to nine runs for one failing head among ten. Two days showed no such break; that is a small sample.
- **A pull request merged by hand, past the queue, has only its narrower pass.** One of the merges since 2026-12-28T19:00Z was made so (#2808), on 2026-12-28. The full suite of `main` then judges it, as ADR-0725 says for every unselected file. The guide asks for `landing.mjs land`, and nothing enforces it.
- The main guard's `selection_miss` compares a failure with the dependents' selection, so for a pull request merged by hand it can name a miss `combined`.
- The replay does not count the runs that an earlier answer saves or a later failure adds.

## Verification

- `scripts/quality/test/ci-test-selection.test.mjs`: the narrower selection takes the changed units, their recorded readers, and the products they reach, leaves other dependents, and never narrows a full one. A change of the module that names the self-merging branches runs the full suite.
- `scripts/quality/test/ci-plan.test.mjs`: the plan step narrows a named branch, and not a landing, a release candidate, a revert of the main guard, or an unnamed branch.
- **To measure on `main`:** the runner wait of the next five landings beside the five above, and a day's landing median and share of waiting by the same scripts ([roadmap](../../../../roadmap/operations/ci-cost-and-duration.md)).
