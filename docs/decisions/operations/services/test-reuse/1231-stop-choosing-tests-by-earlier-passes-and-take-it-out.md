# ADR-1231: Stop choosing tests by earlier passes and take it out

Status: `accepted`
Decision date: 2027-01-02
Supersedes: [ADR-1202](../merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md), [ADR-1211](../merge-admission/1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md), [ADR-1215](../merge-admission/1215-stop-every-proof-after-a-missed-one-until-its-repair-is-on-main.md), [ADR-1226](../merge-admission/1226-leave-what-a-pull-requests-change-does-not-hold-to-its-landing.md)
Supersedes in part: [ADR-1183](../merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decisions 1 to 6, 9, and 10 as far as they rest on proofs; order, steps 3 to 6), [ADR-1225](1225-end-every-proof-when-the-global-setup-of-its-tests-reads-something-else.md) (all but the list of built files that a mapped folder stands for), [ADR-1227](1227-end-a-proof-when-what-made-its-input-was-not-seen.md) (all but the ledger's rule for threads), [ADR-1228](1228-compare-the-whole-of-every-module-a-test-loaded-not-the-functions-of-one-run.md) (decisions 1 and 2)
Amends: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (stage 3 waits for its own 14-day shadow again), and the records that ADR-1211, ADR-1215, and ADR-1226 had amended, which hold again as they stood before: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0774](../continuous-integration/0774-run-the-code-quality-tests-in-six-shards.md), [ADR-0807](../continuous-integration/0807-keep-a-held-heads-rerun-on-its-own-selection.md), [ADR-1035](../merge-admission/1035-rerun-what-mains-change-reaches-after-a-recorded-pass.md), [ADR-1159](../merge-admission/1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md), [ADR-1187](../merge-admission/1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md), [ADR-1214](../merge-admission/1214-land-one-head-without-a-pull-request-of-its-own.md)
Related: `pli_881e7afc837c6c42a7f9c500`, `pli_d4cf77bb9a1de20b9a9a8c41`; [ADR-1224](../check-times/1224-notice-growing-test-and-check-times-and-name-their-cause.md), [order of work](../../../../roadmap/operations/test-and-merge-flow.md)

## Context

The owner asked for the tests to be built again from nothing, so that they stop being the bottleneck. Steps 3 and 4 of ADR-1183 kept the whole old suite and built a choice around it: a test file is skipped when an earlier pass still holds for its tree. The choice was on `main` behind a switch that was never turned on, so it decided no run.

The numbers that came in do not carry it:

- **It saves little.** A replay of 80 landings and their 220 pull requests, with one recorded run, puts the hours of tests at 0.876 of today's. With the 7% that recording adds it is 0.94, and only 43 of the 80 get shorter. Had the recorder seen every Node child it would be 0.89 to 0.91, and every child but Git 0.83 to 0.88. These are estimates, not measured checks.
- **Recording costs time.** Four recorded whole runs took a median of 5,535 seconds of tests against 5,184 in 33 others (+6.8%), which is inside the spread. Seeing more children cost more: one trial run took 10,765 seconds against 9,938 (+8.3%), part of which is the runners. In it the seconds of files with an unseen input fell from 5,098 to 2,986. Whether that saves more than it costs is unknown.
- **It missed defects, for a new reason each time.** Planted faults showed four causes: a folder that an earlier test file had prepared, a thread whose record had no end, a child that nobody saw, and functions that run in one run and not in the next. Each was repaired. Nothing says the fourth was the last.
- **It is much to keep right.** 61 files under `scripts/quality`, about 240,000 bytes, had to agree with the test setup, the recorder, the landing, and the main guard.

The marks that were counted do not change this. Of 102 past failures from 47 changes, 17 ran as recorded and none was missed. The other 85 are unknown and were counted as the recorder's smallest possible record. Two more tests that failed would have been skipped: `managed-deliberation.test.ts` at `2035150e3b` and `loop-owner-deadline.test.ts` at `14e52540fb`. Both were read and judged not to be caused by the change. All 665 planted faults were tried, and tests caught 402. The record missed four single faults, with 13 pairs of a fault and a test, and one of two faults together; one fault (`condition-031`) is unknown. They were not counted again with the repaired comparison. A last sweep of the other faults stopped after 9 of its 12 parts: in 2,610 test files it found no new miss of a single fault.

## Decision

1. **No earlier pass chooses a test.** The jobs, scripts, tests, and the workflow of the choice, its marks, and its stops leave `main`, and so does the function record, which nothing else in the repository reads.
2. **What the choice had changed goes back.** A pull request, a landing, and a push to `main` choose their tests by affected units, rerun after `main` moved, and run in six shards as before ADR-1211. The main guard names `selection_miss`, `combined`, or `unknown`. A landing no longer reads a stop.
3. **No old test leaves or is loosened.** Only tests of the removed code go with it.
4. **Three repairs of the test input ledger stay,** because the reuse shadow of ADR-0565 reads the same ledger: a thread without an end is an unseen child (ADR-1227), a synchronous child without a PID needs a whole record for each of its calls (ADR-1228, decision 3), and a built folder that stands for source is listed with its files (ADR-1225).
5. **A job that only reports has no part in a verdict.** That repair came with the choice's own jobs and holds for `Test reuse shadow` too, so `scripts/quality/lib/ci-consequent-jobs.mjs` stays with that one job.
6. **What was built beside it stays:** the faster build and the split tests, the landing step and the landing of one head, the whole run of `main` every six hours, and the watch over growing times. The watch and the landing used two small parts of the removed code. These are modules of their own now: `scripts/quality/lib/ci-git-commits.mjs` asks Git for a commit, and `scripts/quality/lib/ci-ended-runs.mjs` lists ended runs.

## Alternatives

- **Keep it in shadow.** Each change to the tests' setup would still have to keep it right, for a report that nobody decides by.
- **Turn it on.** The saving is an estimate near the cost of recording, and a miss reaches `main` for up to six hours.
- **Finish step 5 first, so that the recorder sees more.** The trial saw more Node children and cost 8.3% more test time in its one run. Its pull request #3472 was closed without a merge; the branch `noel/record-children-with-a-clean-environment` keeps the code and its record.
- **Keep the function record for the search for overlapping tests (step 6).** That step has not started, and one run does not show every function a test runs (ADR-1228).

## Consequences

- The time of a pull request's check does not fall through this change. What may fall is the time of the whole runs of `main`, which no longer record functions.
- Steps 3 to 6 of ADR-1183 end. How the tests are built again from nothing is not decided here and has not started.
- The last revision with the code is `97e04dfb55`. The pages that describe it, [the function shadow](../../../../foundation/ci-test-function-shadow.md) and [the choice by proofs](../../../../foundation/ci-test-proof-choice.md), stay as records and say that they ended.

## Limits

- Who reads the function record was answered by a search of the repository. Agents who may have read its artifacts by hand were not asked.
- The artifacts of earlier runs stay on GitHub until they expire.

## Verification

- `scripts/quality/test/ci-git-commits.test.mjs` and `scripts/quality/test/ci-ended-runs.test.mjs` hold the two modules that were split out.
- `scripts/quality/test/code-quality-workflow.test.mjs` holds the jobs, and `scripts/quality/test/landing-step.test.mjs` and `scripts/quality/test/main-guard.test.mjs` the landing and the guard without proofs.
- The last whole run before the removal ran 2,868 test files (run 53219989931). The next whole run of `main` after it is to be counted beside it, and every missing file named. The work record holds that count.
