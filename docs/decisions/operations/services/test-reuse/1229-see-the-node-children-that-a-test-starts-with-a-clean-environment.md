# ADR-1229: See the Node children that a test starts with a clean environment

Status: `accepted`
Decision date: 2027-01-02
Amends: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (recorder: a Node child gets it also without `NODE_OPTIONS`, and a killed process keeps a journal), [ADR-1227](1227-end-a-proof-when-what-made-its-input-was-not-seen.md) (decision 2: a thread that keeps a journal is seen, one without a recorder is not), [ADR-1228](1228-compare-the-whole-of-every-module-a-test-loaded-not-the-functions-of-one-run.md) (decision 3: a synchronous child has a PID)
Related: `pli_53865571205faf27db219cbf`, `pli_bda3178c`, `pli_4bd5023e`; [the gaps of the recorder](../../../../foundation/ci-test-reuse-shadow-gaps.md), [the roadmap](../../../../roadmap/operations/test-and-merge-flow.md)

## Context

A file with an input that nobody saw runs after any change (ADR-1227). In the recorded run 53193898429 of `main`, 375 test files and 4,450 seconds had a child without a whole record. A file can have several kinds:

| What nobody saw                                           | Files | Seconds | Alone in its file  |
| --------------------------------------------------------- | ----- | ------- | ------------------ |
| Node, started with an environment of its own              | 176   | 3,207   | 111 files, 2,179 s |
| A system tool, such as `ps`, `chmod`, or `mkfifo`         | 106   | 1,217   | 69 files, 522 s    |
| Node that left no record, mostly because a test killed it | 71    | 597     | not counted        |
| A shell                                                   | 68    | 527     | 48 files, 314 s    |
| Node that was killed after its first record               | 5     | 144     | not counted        |

The product starts its providers with a clean environment, and its tests kill them to see what happens. `execFileSync` and `execSync` hid one more thing: they give no PID, so a child's record had to be found by its arguments.

**Counted before it was built.** 80 landings and the 220 pull requests behind them were replayed against that run. The test time, with 7% for recording, is 94% of today's selection. With these Node children seen it would be 89% to 91%. Seeing every child but Git would give 83% to 88%. Both are estimates from one run.

## Decision

1. **A Node child always gets the recorder.** When the started program is the test's own Node, by its path, on the child's `PATH`, or by the first line of a script, the starter adds two variables. `NODE_OPTIONS` loads a small file from the ledger directory. `LERVO_CI_TEST_STARTER` holds what the caller had asked for. The child takes both away before any other code runs, so its program sees the environment that its caller gave it. `scripts/quality/lib/ci-test-input-clean-start.cjs` owns both sides.
2. **Who decides for itself is left alone.** That is a child that refuses the ledger, names a ledger of its own, or is no Node. A shell or a system tool could show its environment to the test.
3. **Every synchronous start is observed in one place,** `spawn` of Node's `spawn_sync` binding. It names the program, the environment, and the PID, as the asynchronous one does. The ledger finds each child by its PID, and no longer by its arguments.
4. **A process that can be killed keeps a journal.** A child, or a thread, writes each new fact into a file before the observed call goes on. Its record is whole whenever it ends. Vitest ends its own workers after their last hook, so those keep none.
5. **A thread without a record is an unseen child.** Node tells a process of every thread it starts. One with an environment or options of its own has no recorder, and the ledger now says `thread (no recorder)`.
6. **`node --version` is no unseen child.** Node answers from itself and ends before it runs any JavaScript.

A shell that turns into a Node process under its own PID was seen before, although nobody saw what the shell read. It now counts as unseen. The form of the ledger and the list of its reasons stay. The recorder's files changed, so every older proof ends with `setup_changed`.

## Alternatives

- **Let the tests pass `NODE_OPTIONS` to their children.** The product makes those environments, and a test that checks one would see the recorder in it. Each new test could forget it.
- **Put the ledger directory into a variable that stays.** The child's program could see it. The directory is read from the place of the loaded file instead, which a thread inherits too.
- **Write the whole record after each fact.** One write costs as much as the record is long. A journal line costs the same however much came before.
- **Follow every program from the operating system.** It would show shells and tools too. It needs rights that a test run does not have on macOS, and another program for each system.
- **List the harmless tools.** Such a list grows with every new test, and a wrong entry hides a miss.

## Cost

- A Node child takes about 9 ms longer to start and end: 24.8 ms without and 33.5 ms with the recorder, 40 of each, on a busy Mac.
- To find out whether a program is Node takes 23 to 61 microseconds for each start.

## Limits

- Shells and system tools stay unseen. Git is counted as before.
- On Node 22.13, modules that a killed process loaded through `require()` of an ES module are not in its journal. Node reads them itself, and the recorder finds them only when a process ends.
- A Node program other than the test's own, such as a copy, is not given the recorder. It counts as unseen.
- A child that Node's permission model keeps from reading the ledger directory could not start. No test starts one.
- `process.binding` is deprecated. With `--pending-deprecation`, which no test uses, Node would print a warning.
- Who reads a child's environment from outside, as `ps` does, sees the two variables.

## Verification

- `scripts/quality/test/ci-test-input-recorder.test.mjs`: five ways to start a Node child with a clean environment each leave a whole record, and the child sees what its caller gave it. So do a clean child's own child, its threads, and a script. A killed process's journal says the same as the whole record of the same program. A process killed while it waits for a child names it, and one whose journal cannot be written is not whole.
- `scripts/quality/test/ci-test-input-transparency.test.mjs`: the child's variables, their order, its arguments, and a caller's own options are the same with and without the recorder.
- `scripts/quality/test/ci-test-input-program.test.mjs`: which program a command names.
- `scripts/quality/test/ci-test-ledger.test.mjs`: a process without an end is unseen whatever its threads left, and so is a thread without a record.
