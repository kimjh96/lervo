# CI test choice by proofs

Status: `superseded` by [ADR-1231](../decisions/operations/services/test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
As of: 2027-01-02

**This ended on 2027-01-02.** The code of step 4 was taken out of `main`. The page stays as the record of what was built and is written as it stood then; the files it names are in `97e04dfb55`. What tests run today is in [Code quality and commit CI](code-quality-and-commit-ci.md).

This page specifies step 4 of [ADR-1183](../decisions/operations/services/merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) as far as it is built: each run says which test files an earlier pass proves for its tree, and with the switch on it runs only the others. [ADR-1211](../decisions/operations/services/merge-admission/1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) holds the rules. What a proof is and what ends it are on the page of the [function shadow](ci-test-function-shadow.md#when-a-proof-ends).

The repository variable `LERVO_CI_TEST_PROOFS` is the switch:

| Value              | What happens                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| unset or `observe` | The choice is made and reported. It changes neither which tests run nor the verdict. This is today.                             |
| `on`               | The choice decides in the runs named below. The [roadmap](../roadmap/operations/test-and-merge-flow.md) says when it may be set |
| `off`              | No choice is made, and every run selects its tests as before. This is the way back, without a commit                            |

## Which runs it decides for

With `on`, `scripts/quality/lib/ci-proof-admission.mjs` gives the plan of a pull request, of a landing, and of a push to `main` whose tree no landing had the `testSelection` `unproven`. All other runs keep their selection and run as before: a push to `main` that has to run every test, a release candidate's pull request and its own check, a probe of the main guard, the daily run, and a change to what records, compares, or chooses. So does a run that does not know what changed, or that stands on a red `main` whose failure no file stands for.

An `unproven` run has these differences:

- **The shards wait for the choice as well as for the build,** and leave out the files it calls proven. Each checks that the choice is for its own tree. A file the choice never saw runs. `scripts/quality/lib/ci-test-proven-files.mjs` reads the choice for the [sequencer](../../scripts/quality/lib/ci-test-sequencer.mjs).
- **A pull request that a landing follows runs only those in the units of its change.** The units are those of [ADR-1159](../decisions/operations/services/merge-admission/1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md). The other files without a proof are left to the landing ([ADR-1226](../decisions/operations/services/merge-admission/1226-leave-what-a-pull-requests-change-does-not-hold-to-its-landing.md)). They get no proof from this run, so the landing runs them. Whatever merges on its own pass leaves nothing, and neither does a change that selects every test.
- **There are one to six shards,** one for each 600 seconds of test time by the placement profile. When it leaves files out, their jobs are called `Tests without a proof (shard 1/2)`. Whoever needs a run of every test looks for `Tests (shard …)` and finds none here. Only what asks what failed, the main guard and `scripts/quality/lib/landing-run.mjs`, knows both.
- **When no choice could be made or published, every test runs** in six shards called `Tests (shard …)`. A choice that proves nothing gives its run that name too.
- **It records the functions of its tests** and leaves a proof set. So does a pull request or a landing that had to run every test.

It leaves no receipt for the reuse of its tests and no times for the placement profile. Only whole runs do.

## The proof set

After a run that recorded functions, the job `Keep the proofs of this run` publishes `lervo-ci-proofs` for seven days: one compressed file, contract `lervo-ci-proof-set-v1`. It is also written when tests failed. A run that took its tests from an earlier run for identical content leaves none: it recorded nothing, and an empty set would end every older proof. A landing starts only after the runs of its heads have ended, so it finds their sets.

| Field        | Holds                                                                                                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origins`    | One for each shard: its run, commit, tree, parents, tools, built files with their sources, and what its global setup used, and every recorded pass with what the test file used. The older proofs that hold for the tree are here too, each with the run and the tree that passed it. At most 64, those with the most proofs |
| `failed`     | Each test file that failed in the run or in one whose set it read, with the newest such run                                                                                                                                                                                                                                  |
| `countsFrom` | The run from which passes count. It is the run itself when no choice was made, a shard left no whole ledger, or a shard failed for something outside every test file, because some failures may then have no name                                                                                                            |

It holds repository paths, function names, package names, and commit names. It holds no text of a test, no output, and no value of an environment variable. A pass without a function record is left out. So is every pass of a shard whose ledger was cut off or had to drop its path lists, because such a ledger names too little. The same holds for a shard that failed without a failed file, such as by a promise that was rejected after its test had passed: its ledger has `unnamedFailure`, and any of its tests may be the cause. The reporter sets it from Vitest's own result, and the step after the tests (`scripts/quality/ci-test-ledger-salvage.mjs`) sets it when they failed and the ledger names no failed file.

## The choice

The job `Choose tests by their proofs` runs in every run that tests the packages, beside the build. The shards wait for it in every run, because GitHub knows no conditional wait; in the first run on GitHub it ended 89 seconds before the build. It asks GitHub once for the newest sets and takes the newest at each place of [ADR-1202](../decisions/operations/services/merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md): `main` and the landings below the tree, the same branch, and each head that a landing joins. A fork's sets are never read. Then it compares each test file that Vitest finds.

A file is proven when one pass still holds for the tree. Otherwise it is named with the first reason that ended its newest pass, or with one of these:

| Reason           | Meaning                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `no_record`      | No set holds a pass of the file                                                            |
| `failed_since`   | The file failed in a later run than every pass                                             |
| `unread_since`   | A later run than every pass could not name all its failures                                |
| `failed_on_main` | The file failed on a red `main` that the tree stands on                                    |
| `proofs_stopped` | A stop stands, so no proof counts; the detail names its cause and run                      |
| `not_compared`   | The comparison failed, or GitHub no longer has the tree of the pass; the detail says which |

Every file is `no_record` when `main` is red and no file stands for the failure, or when the marker of a red `main` does not read.

The job publishes `lervo-ci-proof-choice` for 14 days. Its `carried.json.gz` is the proof set of the older proofs that hold, for the set this run leaves. Its `choice.json`, contract `lervo-ci-proof-choice-v2`, holds the run, the tree, the sets used, the proven files with the run that passed each, the reason for each other file, and in `left` the ones of these that wait for the landing. It also counts files and seconds for every test, for what the changed units select, for the files without a proof, and in `remaining` for those of them that are not left. The seconds come from the [placement profile](code-quality-and-commit-ci.md), so they are an estimate. The job's summary shows the counts.

## A miss

When tests failed, the job `Compare failed tests with their proofs` reads the run's ledgers and publishes `lervo-ci-proof-misses` for 30 days, contract `lervo-ci-proof-misses-v1`, also when it found none. A failed file that the choice called proven is a miss. In an `unproven` run a proven file does not run, so once the choice decides only a run of every test can show one. The report holds each with the run whose pass was its proof. `complete` is `false`, with the warning `ci_proof_misses_unknown`, when a shard left no whole ledger, a shard failed for something outside every test file, or no failed file has a name. Such a run counts as unknown, not as one without a miss. An unsteady test can be one too. A person decides that, as on the [shadow's page](ci-test-function-shadow.md).

## The stop of every proof

A miss in a run of every test on `main` stops all proofs ([ADR-1215](../decisions/operations/services/merge-admission/1215-stop-every-proof-after-a-missed-one-until-its-repair-is-on-main.md)). When the run's tests fail a second time, the [main guard](code-quality-and-commit-ci.md#the-main-guard) reads `lervo-ci-proof-misses` of that attempt and writes `refs/lervo/proof-stops`. Its one file, `proof-stop.json`, holds `schemaVersion`, `cause`, `commit`, `run`, `at`, at most 64 `missed` files with the run that had proven each, and `repairedBy`.

| Cause            | Meaning                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `proof_missed`   | A file failed twice although a proof said that it still passes. This counts in `observe` too                        |
| `proof_unjudged` | With the switch `on`, tests failed twice and the run does not say, or not completely, whether proofs stood for them |

Every choice then names each file `proofs_stopped`, reads no set, and carries nothing on. The landing step closes a landing whose run left tests out (`proofs_stopped`), and its heads are checked again. While the stop or the mark does not read, every test runs, and such a landing waits (`proof_stop_unread`) for at most ten minutes after its check ended. Then it closes as well.

The guard writes the stop before the mark of the red `main`. A stop that it could not write stays in that mark as `unwrittenStop`, the guard's run fails, and the next guard writes it. Until then it stands from the mark as it would from its ref: no run leaves a test out. A pass does not clear such a mark but is kept in it as `passedCommit`, and the guard that writes the stop clears it.

`node scripts/quality/proof-stop.mjs` shows the stop. After the repair of the cause is on `main`, `node scripts/quality/proof-stop.mjs --repaired <commit>` ends it for the trees that hold that commit. It refuses a commit that is not on `main` (`proof_stop_repair_not_on_main`), and one that the run with the miss already held (`proof_stop_repair_too_old`).

## When it cannot say

A set that does not read, or a GitHub call that fails, ends the choice: the run then has no `lervo-ci-proof-choice`, and its step shows the error while the job stays green. It never falls back to an older set, which could lack a later failure. A proof set or a report of misses that could not be made shows a red job, and so does a job that fails before its own step, such as at its checkout. None of them decides anything: `scripts/quality/lib/ci-consequent-jobs.mjs` names these jobs for the readers of a cancelled run and for the main guard, which pass over them. A run without a choice counts as unknown, not as one without a miss.

## Known limits

- Until the switch is on, only whole runs of `main` record functions, so a pull request's own earlier pass is no proof. The files without a proof are more than they will be.
- A run that was cancelled, or whose set was not made or uploaded, leaves none. The next choice reads the newest set before it, and what failed in that run ends no proof. Nothing that reads the sets can see that one is missing.
- GitHub lists the newest 100 sets. A place whose newest set is older has none.
- The tools of the job that chooses stand for those of the shards. GitHub can give one run two machine images.
- `vite build` finds its `vite.config.ts` by itself, so a change to that file ends no proof through the build. No test file of these shards used `apps/ade/dist` or `packages/catalog/dist` on 2027-01-01.

## Code

- `scripts/quality/lib/proof-finding.mjs`: what a failed run says of the proofs. `scripts/quality/lib/proof-stop.mjs`: the stop. `scripts/quality/lib/main-guard-clear.mjs`: how a stop that is still owed and the mark that holds it end. `scripts/quality/lib/marker-ref.mjs` keeps it in Git, as it keeps the mark of a red `main`.
- `scripts/quality/ci-proof-set.mjs`, `scripts/quality/ci-proof-choose.mjs`, and `scripts/quality/ci-proof-misses.mjs`: the three commands.
- `scripts/quality/lib/ci-proof-places.mjs`: where a pass has to stand. The shadow asks the same function.
- `scripts/quality/lib/ci-proof-set.mjs` and `ci-proof-sources.mjs`: a set's contents, and finding the newest. `scripts/quality/lib/ci-proof-ledger.mjs` reads what a proof holds from a shard's ledger. The jobs `Keep the proofs of this run` and `Compare failed tests with their proofs` install no packages, so what their commands import must not need one. `scripts/quality/test/workflow-script-packages.test.mjs` holds every workflow job to that.
- `scripts/quality/lib/ci-proof-choice.mjs`: the choice, without Git or GitHub. `scripts/quality/lib/ci-proof-choice-run.mjs` brings it the trees, and `scripts/quality/lib/ci-proof-choice-report.mjs` words the result.
- `scripts/quality/lib/ci-proof-build.mjs`: what makes the built files, for the comparison.
- `scripts/quality/lib/ci-proof-admission.mjs`: which runs it decides for, and which record.
- `scripts/quality/lib/ci-base-change-takeover.mjs`: whether a cancelled run had failed by itself. It passes over the jobs that only report.
- Tests: `scripts/quality/test/ci-proof-choose.test.mjs` runs the command that chooses; `scripts/quality/test/ci-proof-admission.test.mjs`, `scripts/quality/test/ci-test-shards.test.mjs`, `scripts/quality/test/ci-proof-set.test.mjs`, `ci-proof-choice.test.mjs`, `ci-proof-build.test.mjs`, and `code-quality-workflow.test.mjs`.
