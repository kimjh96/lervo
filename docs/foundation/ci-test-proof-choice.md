# CI test choice by proofs

Status: `active`
As of: 2027-01-01

This page specifies step 4 of [ADR-1183](../decisions/operations/services/merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) as far as it is built: each run says which test files an earlier pass proves for its tree. [ADR-1211](../decisions/operations/services/merge-admission/1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) holds the rules. What a proof is and what ends it are on the page of the [function shadow](ci-test-function-shadow.md#when-a-proof-ends).

**It only reports today.** It changes neither which tests run nor the verdict, and no check, landing, or release waits for it. The [roadmap](../roadmap/operations/test-and-merge-flow.md) says when it decides.

## The proof set

After a whole run of `main` that recorded functions, the job `Keep the proofs of this run` publishes `lervo-ci-proofs` for seven days: one compressed file, contract `lervo-ci-proof-set-v1`. It is also written when tests failed.

| Field     | Holds                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origins` | One for each shard: its run, commit, tree, parents, tools, and built files with their sources, and every recorded pass with what the test file used |
| `failed`  | Each test file that failed in the run                                                                                                               |

It holds repository paths, function names, package names, and commit names. It holds no text of a test, no output, and no value of an environment variable. A pass without a function record is left out. So is every pass of a shard whose ledger was cut off or had to drop its path lists, because such a ledger names too little.

## The choice

The job `Choose tests by their proofs` runs in every run that tests the packages, beside the build. It asks GitHub once for the newest sets and takes the newest at each place of [ADR-1202](../decisions/operations/services/merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md): `main` and the landings below the tree, the same branch, and each head that a landing joins. A fork's sets are never read. Then it compares each test file that Vitest finds.

A file is proven when one pass still holds for the tree. Otherwise it is named with the first reason that ended its newest pass, or with one of these:

| Reason           | Meaning                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `no_record`      | No set holds a pass of the file                                                            |
| `failed_since`   | The file failed in a later run than every pass                                             |
| `failed_on_main` | The file failed on a red `main` that the tree stands on                                    |
| `not_compared`   | The comparison failed, or GitHub no longer has the tree of the pass; the detail says which |

Every file is `no_record` when `main` is red and no file stands for the failure, or when the marker of a red `main` does not read.

The job publishes `lervo-ci-proof-choice` for 14 days, contract `lervo-ci-proof-choice-v1`. It holds the run, the tree, the sets used, the proven files with the run that passed each, and the reason for each other file. It also counts files and seconds for every test, for the run's own selection, and for the files without a proof. The seconds come from the [placement profile](code-quality-and-commit-ci.md), so they are an estimate. The job's summary shows the counts.

## A miss

When tests failed, the job `Compare failed tests with their proofs` reads the run's ledgers. A failed file that the choice called proven is a miss. The run then publishes `lervo-ci-proof-misses` for 30 days, with each file and the run whose pass was its proof. An unsteady test can be one too. A person decides that, as on the [shadow's page](ci-test-function-shadow.md).

## When it cannot say

A set that does not read, or a GitHub call that fails, ends the choice: the run then has no `lervo-ci-proof-choice`, and its step shows the error. It never falls back to an older set, which could lack a later failure. The jobs stay green, because the readers of a cancelled run and the [main guard](../../scripts/quality/lib/main-guard.mjs) count failed jobs. A run without a choice counts as unknown, not as one without a miss.

Setting the repository variable `LERVO_CI_TEST_PROOFS` to `off` stops the choice without a commit.

## Known limits

- Only whole runs of `main` record functions today, so a pull request's own earlier pass is no proof yet. The files without a proof are more than they will be.
- GitHub lists the newest 100 sets. A place whose newest set is older has none.
- The tools of the job that chooses stand for those of the shards. GitHub can give one run two machine images.

## Code

- `scripts/quality/ci-proof-set.mjs`, `ci-proof-choose.mjs`, and `ci-proof-misses.mjs`: the three commands.
- `scripts/quality/lib/ci-proof-places.mjs`: where a pass has to stand. The shadow asks the same function.
- `scripts/quality/lib/ci-proof-set.mjs` and `ci-proof-sources.mjs`: a set's contents, and finding the newest.
- `scripts/quality/lib/ci-proof-choice.mjs`: the choice, without Git or GitHub. `ci-proof-choice-run.mjs` brings it the trees, and `ci-proof-choice-report.mjs` words the result.
- Tests: `scripts/quality/test/ci-proof-set.test.mjs`, `ci-proof-choice.test.mjs`, and `code-quality-workflow.test.mjs`.
