# ADR-1228: Compare the whole of every module a test loaded, not the functions of one run

Status: `accepted`
Superseded in part by: [ADR-1231](1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) (decisions 1 and 2 ended with the proofs; decision 3 holds in the ledger)
Decision date: 2027-01-02
Amends: [ADR-1183](../merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 1: what counts is the text of each product module that the test loaded, not of the functions it ran), [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (ledger: a synchronous child without a PID needs a whole record for each of its runs)
Related: `pli_80dafd3b65699a39cce326ac`, `pli_bc5d45a8ceacd2ebcadb02e8`, `pli_2daba744`, `pli_f311e235`; [ADR-1227](1227-end-a-proof-when-what-made-its-input-was-not-seen.md), [ADR-1202](../merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md), [the function shadow](../../../../foundation/ci-test-function-shadow.md)

## Context

A proof by functions takes it that a test runs the same functions each time. The count of planted faults found one that does not. `apps/cli/test/terminal-stop-decision.test.ts` failed in 4 of 6 runs with two faults together (`return-028` and `condition-008`), and its proof held. The check of documents that both faults sit in ran never, once, and twice in three runs without any fault. The record was from a run in which it did not run.

**This is not one test.** Two whole recorded runs of `main` on 2027-01-01 (53124649192 and 53124760811) have 2,692 test files whose own text and every input are the same. 115 of them (4.3%) ran other functions in one run than in the other. A third run adds one more file, so it is 116 of the 2,737 files that could be compared at least once. That run shares 1,034 and 1,079 such files with the two. Nobody knows how many more would differ in a fourth run.

| What differed in the 116                                                               | Files |
| -------------------------------------------------------------------------------------- | ----- |
| Already ended by any change, because an input was not seen (ADR-1227)                  | 69    |
| Which of two files made a prepared folder (closed by ADR-1227)                         | 4     |
| A timer or an expiry that came before or after the end, a retry, an order of two tasks | 40    |
| Modules that an `import()` had loaded, or not yet, when the test ended                 | 3     |

Nothing in one record tells such a file from another. 109 of the 116 read the real clock, but so do 795 files that ran the same functions. Two of those that differ show no clock and no process.

## Decision

1. **Every file that a test used counts by its bytes, a loaded module too.** The functions of a run no longer decide, and neither does a part of the module's text. Any change to a loaded module ends the proof, a comment included.
2. **A file that a loaded module may still load late counts too.** When something among the test's inputs leads to a changed file through an `import()`, the proof ends with `late_import_changed`, although this run had not loaded it. `scripts/quality/lib/ci-proof-late-imports.mjs` reads the imports of the tree that passed. A workspace package without an alias in the Vitest configuration, such as `@lervo/ui`, is found by the name in its manifest, and then any file of its folder counts.
3. **A synchronous child without a PID is seen only when each of its runs left a whole record.** `execFileSync` and `execSync` give no PID, so the ledger finds their records by arguments. One whole record could then stand for another call with the same arguments that was killed. `scripts/quality/lib/ci-test-ledger-records.mjs` now needs as many whole records as calls, those of the process's threads included.

The comparison reads the ledger alone, and answers the same with and without a function record. The forms of both stay. The seven reasons that named a part of a module are gone: `input_changed` stands for them. The ledger's files changed, so every older proof ends with `setup_changed`.

## Alternatives

- **Compare the parts of a module: its functions, what runs on load, its exports, and its imports.** The first version of this change did so and left out comments, types, and what was new. The review found two tests that it missed: one walks all exports of a package, the other holds that a name is not exported. It also missed a changed order of lines. Bytes cost 26 seconds more for a merge and 44 for a head, in the mean.
- **Keep a list of the files that varied.** Each new one would be a miss first.
- **Join the functions of several runs.** It makes a miss rarer, not impossible. The third run still found a new file.
- **Count whole modules only for tests that read the clock.** It misses the files that differ without one.
- **Make each such test run the same way every time.** Worth doing where the product waits on a timer, but the next test brings it back.
- **Count every file that a loaded module imports, late or not.** In a first count it raised the mean of pull requests from 5,714 to 5,987 seconds. Most of it was files that a test had replaced, which it never loads.

## Cost

Counted with the nearest of five recorded runs of 2027-01-01, for the last 70 merges to `main` and the 185 heads behind them. Left out are those that end every proof (12 and 17) and those whose tree lies too far from every record to compare (15 and 39). Seconds of test time without a proof, mean and median:

| What is counted                          | 43 merges, before | 43 merges, after | 129 heads, before | 129 heads, after |
| ---------------------------------------- | ----------------- | ---------------- | ----------------- | ---------------- |
| Today                                    | 6,047; 5,088      | 6,161; 5,482     | 5,729; 4,778      | 5,929; 4,816     |
| Once step 5 sees every input (estimated) | 2,377; 94         | 2,655; 118       | 1,921; 73         | 2,324; 81        |

- **Today it costs 1.9% more for a merge and 3.5% for a head.** Most tests that it adds run already, because something they used was not seen.
- **After step 5 it would cost 12% and 21% more.** A few changes pay nearly all of it: those that edit a module which most tests load and few use. The largest rise of a head is 3,220 seconds (`baa8883cd4`), and the next is 3,168 (`103c9bbf4c`). What causes these two was not told apart.
- **Decision 2 costs most when a release raises the version** in `apps/cli/package.json`. Commands read it, and 217 test files load the module that may still start one. That adds about 480 seconds to such a change.
- Reading the imports takes 0.3 to 0.6 seconds for each comparison of two trees.

## Limits

- A file that is read, not loaded, in one run and not in another is not seen in the run without it. Among the 2,253 files of the first pair with no unseen input, none differed in such a file of the repository.
- An `import()` whose name is made while it runs (26 places) or that names a built file (20 places) is not followed, nor is one in a child process beyond what the child itself loaded. `vi.importActual` is not either; in the five files of its six places that were read, the module is an input already.
- The imports are found by their lines, in the form that Prettier gives them. A name in a comment of that form counts too, which ends a proof too much and never too little.
- A new file that hides another one is not seen. When `x.js` appears beside a used `x.ts`, Vitest loads the new file and the proof still holds. The repository has no such pair.
- The name of a workspace package is the first `"name"` of its manifest. That is right in all 73 manifests, and would be wrong in one that names something else first.
- A killed `execFileSync` whose arguments another program's record also ends with could still be taken for it. None was found.

## Verification

- `scripts/quality/test/ci-proof-comparison.test.mjs`: a function that did not run, a new export, another order of lines, and a comment each end the proof, and the answer is the same without a function record.
- `scripts/quality/test/ci-proof-late-imports.test.mjs`: a module behind an `import()`, what it imports, a style, a folder, a package without an alias, and a call over several lines count. What is loaded at once, named by a type, or new does not.
- `scripts/quality/test/ci-test-ledger.test.mjs`: two calls with one whole record are unseen, by a kill before and after the first write, also when a thread made one of them.
- Nine parts of the comparison were taken out one at a time, and a test failed for each. 14 parts of the first version had been tried the same way.
- For each of the 116 files, each module that differed was changed in both runs' trees: every tracked one ends the proof.
- The record in which neither planted function of `terminal-stop-decision` ran is ended by each of the two faults and by both.
- A test that calls `execFileSync` twice with the same arguments, the second killed after it read a file, was recorded for real: `unobserved_child`.
