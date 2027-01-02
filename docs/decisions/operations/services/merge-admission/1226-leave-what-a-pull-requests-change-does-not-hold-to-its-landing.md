# ADR-1226: Leave what a pull request's change does not hold to its landing

Status: `superseded` by [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) (without the choice ADR-1159 alone splits the tests)
Decision date: 2027-01-02
Amends: [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (decision 3: a pull request that a landing follows runs fewer files than all without a proof), [ADR-1159](1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md) (its split between a pull request and its landing stays once the choice decides)
Related: `pli_4bd5023ed588f6bf8c87df93`, `pli_ca74c1892fbc34a8dc43d77b`; [order of work](../../../../roadmap/operations/test-and-merge-flow.md)

## Context

The switch of ADR-1211 may go on only when the check of a pull request and its landing both take less time than today, with the time of recording counted. A replay of past pull requests says that the check would not.

It took one in three of the pull requests merged from 2026-12-30 to 2027-01-01, without releases and joined landings: 95. For each it made the tree that its last passed run tested, and the tree that was merged. 10 changed documents only, one tree could not be made again, and 6 changed what judges tests and run everything either way. These are the other 78, in hours of test files on one worker:

| What runs                                | Check | Landing | Both | Sum below today's in |
| ---------------------------------------- | ----- | ------- | ---- | -------------------- |
| Today                                    | 124   | 171     | 295  |                      |
| Every file without a proof (ADR-1211)    | 126   | 111     | 237  | 49 of 78             |
| The split of ADR-1159 kept (this record) | 98    | 112     | 209  | 73 of 78             |

Today the check leaves the dependents of a change to the landing (ADR-1159). ADR-1211 had it run them again, and the landing then ran most of them once more. In 76 of the 78, `main` had moved between the check and the merge, by a median of 1.8 hours, and that ended the pass the check had just made. So running a dependent early saved the landing 0.4 of 112 hours.

## Decision

1. **A pull request that a landing follows runs the files that are both without a proof and in the units of its change.** The units are those of ADR-1159, with the files that failed on a red `main`. The plan says in `landingFollows` whether a landing tests the change again. It asks the same question for the units and for the distribution checks.
2. **The other files without a proof are left to the landing, by name.** `choice.json` lists them as `left`. They are not proven: the set this run leaves holds no pass of them, so the landing finds none and runs them.
3. **Whatever merges on its own pass leaves nothing.** A landing, a release candidate, a revert of the main guard, a push, and a branch that is not known run every file without a proof, as before.
4. **A change that selects every test leaves nothing either.** It has no units that could tell what lies outside them.
5. **A run that leaves a file out is never called a run of every test,** whether the file is proven or left. Its jobs are `Tests without a proof`.

**Failure meaning.** As in ADR-1159, a passing check says nothing about the files it left. The landing says it.

## Alternatives

- **Turn the switch on as built.** The sum still falls, to 0.80 of today. But the check is not shorter, and the condition asks for both.
- **End proofs by the jobs of the workflow instead of the whole file.** 22.4% of what landings ran again was due to a change of `code-quality.yml`, and most such changes touch no job that runs tests. Measured on the same 78, it saves 1.3 hours of 111, because other changes end the same proofs. Not done.

## Limits

- It is a replay. The record of one run of `main` stands for all trees, some of them three days older. Seconds of test files are not minutes of waiting: builds, set-up, and the queue for runners are not in them.
- With 10% more time for recording, the check takes 0.87 of today, the landing 0.72, and their sum 0.78, which is below today's in 44 of 78. With 40%, the check takes 1.10 and the sum 0.99. What recording costs on CI is not known: one recorded run showed nothing above the spread between runners. The real value has to come from pull requests and landings before the switch goes on.
- Each pull request is counted with its last run and as if it had landed alone. Earlier pushes, and landings that join several heads, are not in it.
- A break outside the units is found by the landing, not by the check, as today.

## Verification

- `scripts/quality/test/ci-proof-choice.test.mjs`: the files left are unproven and not run; nothing is left without a landing or without units; a landing runs what the newer run of its head left; a run that leaves out any file is no run of every test.
- `scripts/quality/test/ci-test-shards.test.mjs`: no shard runs a file that is left, and one the choice never saw runs.
- `scripts/quality/test/ci-plan.test.mjs`: a landing follows a named branch, and not a landing, a release candidate, a revert, or an unnamed branch.
- `scripts/quality/test/code-quality-workflow.test.mjs` and `ci-proof-choose.test.mjs` beside it: the job that chooses hears it from the plan, and its command leaves files only when it hears "true".
- **To measure:** the check and landing of real pull requests beside today's, with recording, before the switch goes on.
