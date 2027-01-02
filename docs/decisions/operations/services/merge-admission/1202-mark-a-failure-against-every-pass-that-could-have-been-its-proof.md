# ADR-1202: Mark a failure against every pass that could have been its proof

Status: `superseded` by [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) (the marks left with the choice they were made for)
Decision date: 2027-01-01
Amends: [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (order, step 3: not one run on the tree of the last pass, but three on the failed tree and on each tree whose pass could be the proof; the step may be built before the steps ahead of it are measured)
Related: `pli_da98586ba68dd6a2db2dca9f`; [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md); [the function shadow](../../../../foundation/ci-test-function-shadow.md), [order of work](../../../../roadmap/operations/test-and-merge-flow.md)

## Context

Step 3 of ADR-1183 asks, in shadow, whether proofs by functions would have run each test that failed. It said that the failed file runs once more on the tree where it last passed, and that this record gives the mark. Two things in that are too narrow:

- **Step 4 has more than one proof to choose from.** A file is skipped when any one of its proofs holds. A landing can stand on a pass of `main` and on a pass of each head it joins. A mark from the newest pass alone says "would run" where an older pass of another head would have skipped the file. Such a miss would go unseen, and the count of 100 would mean less than it says.
- **One run does not tell a repaired failure from an unsteady one.** ADR-1183 asks for that verdict before anyone sees the marks, but names no rule for it.

## Decision

1. **A mark asks every pass that step 4 could use.** For a failed file these are, among the runs that had ended when the failed run began, the newest pass on the same branch, the newest on `main` or on a landing that the failed tree's place on `main` holds, and for a landing the newest of each head it joined. The file counts as skipped when one of them still holds. It counts as marked to run only when all of them are ended. When none holds and one cannot be read, the mark is unknown.
2. **Each tree runs the file three times.** These are the failed tree and the tree of each such pass. The record of a passing run is compared with the failed tree. The tools compared are those of the two original runs, since the runs made again share theirs.
3. **The verdict on a failure comes from its runs and its repair, never from the marks.**
   - It is repaired when it fails three times of three on its own tree and passes in a later run, on another tree, that holds every commit that failed.
   - It is unsteady when the same test fails with the same error on a tree where it had passed.
   - Otherwise it is undecided, and a person settles it in `scripts/quality/ci-proof-settlements.json` from the failure and its repair. The report withholds the marks of undecided failures.
   - It waits four days for a repair and then counts as unknown. A failure that waits or is unknown and would have been skipped is no miss, but the report names it, and a person reads it before step 4 opens.
4. **Two files of the repository hold what people decide:** the settlements, and the time from which the count runs. A miss starts the count again by moving that time.
5. **Only the first attempt of a run records.** The main guard runs failed jobs again and reverts a merge when they fail twice. A test that fails because of the recorder then passes in the second attempt, which judges without it.
6. **This step may be built before steps 1 and 2 are measured.** It changes no check and only watches. The order of ADR-1183 holds for its merge: it follows the landing step on `main`.

## Alternatives

- **Compare with the record of the last six-hour run.** Within three hours most tests run something that has changed since, so nearly every mark would say "would run" and the count would prove nothing.
- **Record every run.** Then no file needs to run again. It makes every pull request slower, and step 3 must not.
- **Take a failure as repaired when the next run passes.** An unsteady test does that too, and would fill the 100 with failures that say nothing of a change.

## Consequences

- A failure costs about three trees with an install, a build, and three runs each, instead of one tree and one run. At most 16 trees run in one sweep, two at a time, and the rest wait for the next.
- A tree that GitHub no longer has, or that lacks the recorder, leaves the mark unknown. The first days hold many of these, because every tree from before this change lacks it.
- No slowdown from the recorder was measured on GitHub's runner. On 2027-01-01 one runner ran 62 of the 2,515 test files seven times with it and seven times without, in alternation: a median of 105.8 against 108.0 seconds, and paired rounds differ by -6.4% to +1.1% (95%). One runner and 62 files do not show what a whole run costs. ADR-1183 expected up to a third more. On a Mac under load, 14 small files had taken 483 instead of 345 seconds, 40% more; why is not known. Recording stops when an earlier run of `main` still tests.

## Limits

- **How long the count takes is not known.** In a trial reading of 48 hours on 2027-01-01, 62 of 590 ended runs had failed. About 26 of them were read, and 3 had a failed test file. At so few failures a day 100 would take weeks, so failures of the weeks before are run again with the recorder laid over their trees, and they count too.
- **Past failures were all marked to run.** On 2027-01-01, 102 failures from 47 changes failed three times of three on their own tree and passed three times of three on the tree before. None was missed and none unknown, with the comparison of this decision and again with that of [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md). The 102 are not independent: one change gives 20, and 16 are the same test file failing again on the same branch before its repair. By branch and test file they are 86, from 40 branches. Whoever turns step 4 on decides whether that fills the 100. They are not all past failures either: 45 of the chosen changes were not run, because the trial was stopped once 100 had been reached. Of 41 more files, 31 passed on both trees here, 8 failed on both and have no mark, and 2 were unsteady. They were not counted. The recorder laid over an old tree replaces some of its files, and that undid the fault of one change.
- **Two past failures would have been skipped.** Both passed three times of three on both trees when run again, and a reviewer read each. Neither seems to come from its change, so neither counts as a miss:
  - `apps/cli/test/managed-deliberation.test.ts` (commit `2035150e3b`, run 51164409864): the change is in `apps/ade` and `packages/ui`, and the test ends a stalled provider in time.
  - `packages/repository-knowledge-runtime/test/loop-owner-deadline.test.ts` (commit `14e52540fb`, run 51845947147): the change is one other test file, and the test counts timers.
- A rare unsteady test can fail three times of three and then pass. It then counts as repaired.
- Planted faults are not made by this change.

## Verification

- `ci-proof-failures.test.mjs` finds the passes and the repair in a real repository with two heads and their landings.
- `ci-proof-verdict.test.mjs` holds the rules of decisions 1 and 3.
- `code-quality-workflow.test.mjs` evaluates when the recorder is on, and holds it off in a second attempt.
- `ci-proof-git.test.mjs` shows that an origin that does not answer is never read as a tree that is gone.
