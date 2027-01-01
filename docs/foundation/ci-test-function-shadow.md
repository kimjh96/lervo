# CI test function shadow

Status: `active`
As of: 2027-01-01

This page specifies step 3 of [ADR-1183](../decisions/operations/services/merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md): a record of the functions each CI test file runs, and the marks that say what proofs by functions would have done with each failed test. [ADR-1202](../decisions/operations/services/merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md) holds the rules of the marks. The [roadmap](../roadmap/operations/test-and-merge-flow.md) holds the condition that ends the step.

**Nothing here chooses, skips, or judges a test.** No check, landing, or release waits for it. The [choice by proofs](ci-test-proof-choice.md) reads the records. It only reports until its switch is on, and every run it decides for then records too.

## The function record

**When.** The plan, `scripts/quality/ci-plan.mjs`, asks for it in `recordFunctions`, only for a run on `main` that runs every test. The tests then run with `LERVO_CI_TEST_FUNCTIONS=on`, in the run's first attempt only. The [main guard](../../scripts/quality/lib/main-guard.mjs) runs failed jobs again and reverts a merge when they fail twice, so the second verdict never rests on the recorder. Setting the repository variable of that name to `off` stops the record and the sweeps.

| Code of the plan             | Meaning                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `ci_proof_recording_stopped` | An earlier run of `main` still tests. Recording slows the tests, and the runs would fall further behind.                     |
| `ci_proof_recording_unread`  | GitHub did not say within ten seconds whether one does. This run records nothing. The plan goes on, and so does every check. |

**How.** A Vitest setup file, `scripts/quality/lib/ci-proof-recorder.mjs`, asks V8 which functions ran, in the process of each test file. It comes before every other setup file, so its last hook runs after theirs. It needs the test input ledger beside it (ADR-0565), which names everything else the file used. Each test file of a recorded run also gets a temporary directory of its own (`scripts/quality/lib/ci-proof-own-directory.mjs`). A folder that `copyPrepared` otherwise makes once for many files is then made by each, and each record names the code that made it. A test file without a record is unknown, never unchanged:

| Code in the log               | Meaning                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `ci_proof_process_shared`     | The process ran another test file first, so V8 had named functions             |
| `ci_proof_record_failed`      | V8 or the disk refused; the line has the reason                                |
| `ci_proof_record_unreadable`  | The record was cut off while it was written                                    |
| `ci_proof_record_not_written` | The shard could not publish its record; its tests and verdict stay as they are |

**What it holds.** Each shard publishes `lervo-ci-test-functions-<shard>` for seven days: one compressed file, contract `lervo-ci-proof-record-v1`.

| Field        | Holds                                                                  |
| ------------ | ---------------------------------------------------------------------- |
| `run`        | The run, attempt, and commit, as in the ledger                         |
| `files`      | Each test file with the numbers of its modules                         |
| `modules`    | Each module's repository path with the numbers of the functions it ran |
| `names`      | The function names                                                     |
| `unrecorded` | The test files without a record                                        |

It holds repository paths and function names. It holds no source text, no value, and no path outside the repository.

The ledger holds what Vitest's global setup used in `setup`, in the same fields as for a test file ([ADR-1225](../decisions/operations/services/test-reuse/1225-end-every-proof-when-the-global-setup-of-its-tests-reads-something-else.md)). The setup runs in Vitest's own process before any test file, and no test runs when it fails. `scripts/quality/lib/ci-test-setup-record.mjs` starts and ends its record. `null` means that nobody recorded it. The log then has `ci_test_setup_not_recorded` with the reason, unless the record was lost later. When the setup used something that nobody saw, any change ends the proofs.

The ledger gains two fields for each file. `failures` holds, for at most 32 failed tests, the test's full name and the first 200 characters of its error's first line, with temporary paths, identifiers, and numbers taken out. The job's public log shows the same line. The state of the sweeps keeps it too. `read` holds the inputs whose bytes the test read, apart from those it only looked for. A source file read as text is compared by its bytes, not by its parts.

## When a proof ends

`scripts/quality/lib/ci-proof-comparison.mjs` compares a passed file's record with another tree. Each difference has a reason; no reason means that the proof holds.

| Reason                                             | The other tree                                                                                                                                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup_changed`                                    | Changes the workflow, the test setup, a `tsconfig`, the recorder, or something that Vitest's global setup used. This ends every proof.                                                 |
| `setup_unrecorded`                                 | Is compared with a run that did not record its global setup. This ends every proof.                                                                                                    |
| `environment_changed`                              | Ran with another Node, pnpm, Git, or system image                                                                                                                                      |
| `build_changed`                                    | Changes a script, compiler, or bundler that the `build` scripts of the workspace run. This ends every proof that used a built file.                                                    |
| `test_file_changed`                                | Changes the test file                                                                                                                                                                  |
| `function_changed`, `load_changed`                 | Changes the text of any function of a loaded module, or of code that it runs on load                                                                                                   |
| `export_changed`, `import_gone`                    | Changes where an imported name comes from, or no longer has the module                                                                                                                 |
| `new_module_runs`, `module_gone`                   | Loads a module that does something when it loads, or lacks one that was loaded                                                                                                         |
| `late_import_changed`                              | Changes a file that the test had not loaded, and that something it loaded leads to through an `import()`                                                                               |
| `input_changed`, `listing_changed`, `tree_changed` | Changes a file that was read, a directory that was listed, or a tree that was copied                                                                                                   |
| `absent_path_appeared`                             | Has a path that the test looked for and did not find                                                                                                                                   |
| `dependency_changed`, `manifest_changed`           | Has another version of a package the test used, or a manifest that resolves its modules differently                                                                                    |
| `unseen_input`                                     | Changes anything, and the ledger says that an input stayed unseen ([ADR-1227](../decisions/operations/services/test-reuse/1227-end-a-proof-when-what-made-its-input-was-not-seen.md)). |

**A loaded module counts as a whole** ([ADR-1228](../decisions/operations/services/test-reuse/1228-compare-the-whole-of-every-module-a-test-loaded-not-the-functions-of-one-run.md)). Which of its functions a test runs can differ from one run to the next. Of 2,692 test files with the same text in two runs, 115 ran other functions. So the comparison reads the ledger alone, and the function record does not change its answer. An input that no process read by its path is taken as loaded. `scripts/quality/lib/ci-proof-modules.mjs` compares its parts in the text that esbuild hands Vitest, without types and comments, and `scripts/quality/lib/ci-proof-source-parts.mjs` finds them. `scripts/quality/lib/ci-proof-late-imports.mjs` finds what the test may still load late.

## The sweep

`.github/workflows/test-proof-shadow.yml` runs every six hours and by hand. It reads GitHub with a read-only token. The jobs that run code of a pull request get no token.

1. **Find.** It lists the ended Code quality runs of four days, and reads each failed one that no sweep has read. Each failed test file becomes an entry with the passes that could have been its proof.
2. **Run again.** Each tree gets a job: install, build, and the files three times, recorded. At most 16 trees run in a sweep, two at a time. A tree whose job left nothing is asked for once more.
3. **Mark.** `scripts/quality/lib/ci-proof-marks.mjs` compares each pass with the failed tree, and each failure gets its verdict. The newest two recorded whole runs of `main` are compared too: both passed, so each file marked there is a false mark.

A failure that would have been skipped and has no known repair is no miss, because nothing shows that the change caused it. It did fail three times of three, or its tree could not be run three times. The report counts such failures apart and names each with its verdict or reason. A person reads them before step 4 opens.

It leaves the artifact `lervo-ci-proof-shadow` for 90 days. `report.md` is the summary for people, and `state.json` goes to the next sweep.

| Verdict     | Meaning                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------- |
| `repaired`  | It failed three times of three, and a later run passes with the failed change inside          |
| `unsteady`  | The same test fails with the same error on a tree where it had passed                         |
| `undecided` | Neither. A person settles it in `ci-proof-settlements.json` before reading its marks          |
| `waiting`   | It failed three times of three, and no later pass is known yet. This lasts four days at most. |
| `unknown`   | Nothing can be said, for one of the reasons below                                             |

| Reason of an unknown   | Meaning                                                         |
| ---------------------- | --------------------------------------------------------------- |
| `tree_gone`            | GitHub no longer has the commits, or they make another tree now |
| `no_pass_found`        | None of the 24 runs opened for each place passed the file       |
| `tree_not_tried`       | Its job left no result twice                                    |
| `recorder_missing`     | The tree is from before the recorder                            |
| `tree_differs`         | The checkout in the job was not the tree asked for              |
| `cut_off`              | The job ended before its files had run                          |
| `does_not_pass_there`  | The file passes no more where it had passed                     |
| `functions_unrecorded` | It passed there without a function record                       |
| `setup_unrecorded`     | It passed there without a record of the global setup            |
| `no_repair_seen`       | No later run with the change inside passed within four days     |

| Note of a sweep              | Meaning                                                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `ci_proof_shadow_started`    | No earlier state was found, so the count starts here                                                                                |
| `github_budget_spent`        | It keeps 400 hourly requests for the checks and releases, and the rest waits for the next                                           |
| `ci_proof_ledger_missing`    | So many failed runs left no ledger that names its tree: their tests never ran, or the ledger expired or is from before the recorder |
| `ci_proof_whole_runs_unread` | The two whole runs could not be read; the next sweep counts them                                                                    |

A Git or GitHub failure that is none of these ends the sweep as failed. So does a record or a state of another contract (`ci_proof_record_contract`, `ci_proof_shadow_contract`) or a list of runs longer than GitHub gives (`ci_proof_runs_too_many`). The next one starts from the last state that was published, so nothing is counted from a half-read sweep.

**Where it is.** `scripts/quality/lib/ci-proof-failures.mjs` finds the failures, their passes, and their repairs, and asks `scripts/quality/lib/ci-proof-git.mjs` for the commits. `scripts/quality/lib/ci-proof-configuration.mjs` turns the recorder on in a tree that runs again. `scripts/quality/test/ci-proof-failures.test.mjs` holds the finding in a real repository.

**Settling.** An entry of `scripts/quality/ci-proof-settlements.json` is `"<run>.<attempt>:<file>": { "verdict": "repaired" or "unsteady", "why": "…" }` below `settled`. `countFrom` is the time the count starts from; a miss moves it to the repair of its cause.

## Known limits

- A rerun of a failed run replaces that attempt's ledger, and a cancelled run is not read. Their failures are not counted.
- A landing's or pull request's pass on a branch with no tie to the failed tree is not asked, and step 4 could not use it either.
- The ledger's `host_state` and `shard_written_input` are not counted as unseen here. A proof can hold although the machine or another test changed something.
- When two modules passed on whole both export a name, the comparison does not see which one wins.
- The import names of the workspace are read from today's Vitest configuration, not from that of the older tree.
- A program that Vitest started before its global setup, such as esbuild's service, is not seen when the setup uses it.
- A child process is seen only where the ledger's recorder reaches it, and its functions are not recorded. What it read counts by its bytes. One that `execFileSync` or `execSync` started has no PID, so each of its runs must leave a whole record (`scripts/quality/lib/ci-test-ledger-records.mjs`). A thread that was ended from outside counts as unseen.
