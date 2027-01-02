# ADR-1227: End a proof when what made its input was not seen

Status: `accepted`
Superseded in part by: [ADR-1231](1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) (proofs and the temporary directory of each test file ended; the ledger still counts a thread without an end as an unseen child)
Decision date: 2027-01-02
Amends: [ADR-1183](../merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 2: an unseen input ends the proof after any change, not only after one to a package the test touches), [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (ledger: a thread that was ended from outside counts as an unseen child)
Related: `pli_98a56f5e188a80633075f976`, `pli_2daba744`, `pli_f311e235`; [ADR-1202](../merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md), [ADR-1225](1225-end-every-proof-when-the-global-setup-of-its-tests-reads-something-else.md), [the function shadow](../../../../foundation/ci-test-function-shadow.md)

## Context

The count of planted faults found three more misses, in 12 pairs of a fault and a test file. Each file failed three times of three with its fault, and its proof still held. All three are one kind of hole: the test used something that other code had made or read, and nobody had written down that code.

| Fault         | Files | What the record did not say                                                                                                                                                                                                                                                                                   |
| ------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `return-060`  | 9     | `copyPrepared` makes a folder once a run, and later test files copy it. Only the file that came first had a record of the functions that made it. In the run used for the count, 199 files used such a folder and 155 of them only copied.                                                                    |
| `unnamed-024` | 2     | A child process loaded the sources through module hooks. Node runs those in a thread and ends it with the process, without a word. The thread's record is written at most once a second, so it lost what it read last. The ledger saw the child's main thread end as it should and called the child observed. |
| `load-063`    | 1     | The test bundles a package with esbuild, a program without the recorder. The ledger said so. The comparison then looked only for changes in packages that the test itself had touched, and the bundled one was none of them.                                                                                  |

## Decision

1. **In a run that records functions, each test file has a temporary directory of its own.** `scripts/quality/lib/ci-proof-own-directory.mjs` is the last setup file of such a run and makes it inside the run's directory. `copyPrepared` keeps its folders in the temporary directory, so every file prepares what it uses, and its record names the code that did it. The same holds for anything else that one file would leave there for another. Other runs share one directory as before.
2. **A thread that did not end its record is an unseen child.** The ledger counts it as `thread (incomplete record)`, for the test's own process and for its children. A thread writes its record once when it starts. One that is ended within a second would otherwise leave nothing that says it ran.
3. **An unseen input ends the proof after any change.** What nobody saw can be any file of the repository. This holds for every reason that hides an input: a child without a record, a connection, an incomplete module graph, a path that could not be read, and an untracked file. Git in the repository already counted this way.

The form of the records, the form of the ledger, and the list of reasons stay. The recorder's own files changed, so every older proof ends with `setup_changed`.

## Alternatives

- **Carry the maker's record to every file that copies.** The record of the first file also holds all that its own tests ran, so the copies would rerun for changes they never met. V8 names each function once, so the part that made the folder cannot be told apart afterwards.
- **Write the record of a thread after each read.** It would keep these files' proofs. But a thread can be ended between a read and its record, and nothing would tell.
- **Let `copyPrepared` read who may share its folders.** It closes the same hole, for this one function only.
- **Count the packages that the touched ones depend on.** The bundled package was not among them: the test named it in a text that it handed to esbuild.
- **List the harmless programs, such as `ps` and `chmod`.** Such a list grows with every new test, and a wrong entry hides a miss.

## Cost

Counted with one recorded run of 2,829 test files and 9,185 seconds, for the 21 merges to `main` that followed it. Six of them end every proof, before and after. Of the other 15, at the median:

| Tests without a proof                              | Before                  | After                     | More               |
| -------------------------------------------------- | ----------------------- | ------------------------- | ------------------ |
| Median of the 15 merges                            | 497 files, 4,657 s      | 576 files, 4,974 s        | 79 files, 317 s    |
| The three merges with the largest difference, each | 122 to 123, about 433 s | 494 to 495, about 4,655 s | 372 files, 4,222 s |

- **The first row takes one median from another.** Merge by merge, the median difference is 72 files and 173 seconds.
- **All of it comes from decision 3.** 436 files, 47% to 49% of the test time, have an input that nobody saw. A change that reaches few tests pays most. Step 5 of the [roadmap](../../../../roadmap/operations/test-and-merge-flow.md) gives this back, when the recorder sees child processes that start without it.
- **Decision 1 added none in these 15 merges.** The functions that make a folder were added to the 155 files that only copied. The same tool marks nine more files for `return-060`, the nine that were missed, so it does see them.
- **Decision 2 adds two files** of that run that had no other unseen input. Threads that ended within a second left no trace in it, so their number is not known.
- **Preparing takes longer.** One folder took 204 to 236 ms for the knowledge fixtures and 344 to 799 ms for the sessions, three of each on a busy Mac. For 155 files that is about 45 seconds of test time in a recorded run, half a percent.

## Limits

- Vitest's transformed modules and Node's compile cache stay shared in the run's directory. They are named by their content, or checked against it.
- A test that writes to a fixed path outside its temporary directory can still leave something for another one. A search for tests that write below `/tmp` and its kin by name found two, and both make a folder of a new name there.
- A thread that starts without `NODE_OPTIONS` has no recorder and leaves no trace. No test was found that starts one.
- The cost stands on one run's records. Tests that came later are not in it.

## Verification

- `scripts/quality/test/ci-proof-recorder.test.mjs`: in a real recorded run, both of two files that start from one prepared folder name the function that made it. The directory comes after every other setup file.
- `scripts/quality/test/ci-test-input-recorder.test.mjs`: the thread of the module hooks and a worker stopped at once leave a record without an end, and a worker that ends by itself leaves a whole one.
- `scripts/quality/test/ci-test-ledger.test.mjs`: a thread without an end makes its child, or the test's own process, unseen.
- `scripts/quality/test/ci-proof-comparison.test.mjs`: each of the six reasons ends the proof after a change far from everything the test used, and not without a change.
- Each part of the change was taken out once, and its test failed.
- The 12 test files were recorded again on macOS with this change and compared with the same three faults: 12 of 12 are marked. A change to the README alone ends three of them, those with an unseen input.
