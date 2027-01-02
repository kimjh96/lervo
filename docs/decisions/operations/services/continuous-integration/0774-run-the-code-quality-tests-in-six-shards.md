# ADR-0774: Run the Code quality tests in six shards

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-1211](../merge-admission/1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (until ADR-1231), [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
Amends: [ADR-0496](../0496-share-exact-ci-builds-and-separate-release-generation-from-verification.md) (four test shards with two workers each), [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (a trusted run passed its four shards), [ADR-0691](../../../execution/verification/0691-salvage-partial-test-ledgers-from-cancelled-shards.md) (A1: a trusted main run passed all four shards)
Related: [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), [ADR-0767](0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md), `pli_0acad109`, `pli_bb2b33fa`

## Context

A release waits for a passed full Code quality run on `main` (ADR-0767), so the time from merge to a green `main` is the time a release waits. The test shards are the longest part of that run.

- **Main push runs.** Of 95 push runs on `main` measured for `pli_0acad109`, 51 succeeded. Their median wall time was 18.8 minutes and their p90 31.6. The span from the first shard start to the last shard end had a median of 12.7 minutes and a p90 of 15.8.
- **Per shard.** In eight recent successful push runs, each shard spent 20 to 28 seconds preparing and 3 to 7 seconds after its tests. `Run tests` took 459 to 940 seconds, mostly 560 to 820. The fixed cost of one more shard is therefore about half a minute of runner time.
- **The runner cap.** The account runs at most 20 Linux jobs at once (ADR-0741). When runners were free, a shard waited 2 seconds to start; when they were not, it waited 85 to 678 seconds.

## Decision

1. **Six shards.** The `test` job of `code-quality.yml` runs `shard: [1, 2, 3, 4, 5, 6]`, named `Tests (shard <n>/6)`, each with `--shard=<n>/6` and two workers. The CI sequencer places files by the recorded durations for whatever count Vitest passes; that placement already took a count.
2. **One definition.** `scripts/quality/lib/ci-test-shard-jobs.mjs` holds the count, the job name, a pattern that matches a shard job of any count, and `holdsEveryCiTestShard`. The workflow test pins the matrix and the job name to it. The tests reuse receipt, the shadow's history trust, its ledger and duration readers, the ledger sources, and the main guard read shard jobs through it.
3. **A run is judged by its own matrix.** A run covers its tests when its succeeded jobs hold shards 1 to N of one count N. A run from before this change, with four shards, still reads as complete; a run whose shard names mix two counts, or lack one shard, does not. This replaces "four shards" in ADR-0565's pull request trust and "all four shards" in ADR-0691's A1 for `main`. The shadow's 30-hour window holds both kinds for a day after the merge.
4. **Release admission repeats the rule.** Release scripts may not import quality scripts ([repository script architecture](../../../../architecture/repository-scripts.md)), so `scripts/release/lib/ci-release-admission.mjs` keeps `coversEveryTestShard`, the same rule. Its test builds the shard names from the workflow's own matrix, so a count change that the admission does not follow fails that test.

## Consequences

- **Shorter test span.** At the measured per-file durations, a shard's tests take about two thirds as long, an expected span of 7.5 to 8.5 minutes against the 12.7-minute median.
- **Runner time.** About one more runner minute per full run, from the two added shards' fixed cost.
- **Runner cap.** One full run holds six runners at once instead of four. When several runs overlap, shards wait longer for a runner under the cap of 20. The measurement day reports queue time beside the test span, so a gain in the span that the queue eats shows up.
- **API cost of the shadow.** A history run now costs up to 10 requests instead of 8: two more ledgers to download. The shadow's budget gate and guard use the higher figure.
- **Reuse resets once.** The tests reuse digest covers the whole tree, workflow included, and the shadow's G covers the `test` job definition, so no earlier run's receipt or shadow result matches a tree with six shards. The first day after the merge runs every test once.

## Verification

- `scripts/quality/test/ci-test-shard-jobs.test.mjs`: the name, the any-count pattern, and a matrix that is complete only with every shard of one count.
- `scripts/quality/test/code-quality-workflow.test.mjs`: the matrix, the job name, and the Vitest shard argument follow `CI_TEST_SHARD_COUNT`.
- `scripts/quality/test/ci-content-reuse.test.mjs` and `scripts/quality/test/ci-test-shadow-run.test.mjs`: a four-shard run is still reused and trusted; a run missing its last shard or mixing two counts is not. A six-shard run gives each shard its job time in the shadow report.
- `scripts/release/test/ci-release-admission.test.mjs`: the workflow's own shard names admit, a four-shard run admits, and a missing shard, mixed counts, or no shards refuse.

## Rollout

1. One pull request carries the workflow, the readers, the tests, and the documents (Sena). No CLI release is needed: none of it ships in the CLI.
2. After the merge, a day of `main` push runs is measured on `pli_0acad109` for median and p90 wall time, test span, and shard queue time, against the numbers above. Done when the test span is under 9 minutes.
