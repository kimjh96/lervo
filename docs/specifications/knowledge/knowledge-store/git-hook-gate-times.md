# Where a Git hook gate waits

Status: `proposed`
As of: 2026-12-27

Lervo's Git hooks wait 2 seconds for `lervo knowledge gate` ([delivery](delivery.md#lervo-git-hooks), [the gate's own cost](agent-memory-performance.md#the-git-hook-gate)). A check that comes later is recorded as `failed_open`, and its record says that it was late, not what it waited for. From 2026-12-25T19:58Z to 2026-12-26T20:05Z, 23 of 832 Git-hook checks in Lervo's own project had no decision in time (2.8%), 19 of them late. The provider's tool hook had decided 21 of those 23 actions in time, so by ADR-0855's measure 2 of 832 had no check (0.24%). The goal stays under 1% of Git-hook checks (pli_6867c925).

So each gate a hook runs leaves one line that says when it reached each stage (`apps/cli/src/knowledge-gate-times.ts`). The gate appends it to `gate-times/<UTC day>.jsonl` in the terminal runtime store, `~/.lervo/terminal-hooks` on macOS. The line is written last, after the check is decided and its record was tried, so it delays no decision. It is a file and not an event, because a gate that waits for the store's writer would have to wait again to say so.

## The line

- `schemaVersion`: 1.
- `checkId`: the check's ID, which its `knowledge.action.checked` events also carry ([ADR-0855](../../../decisions/knowledge/store/0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md)). Whether the check was late, allowed, or held is read from them.
- `action`: `commit` or `push`.
- `startedAt`: when the gate's process started.
- `launchToStartMs`: from the hook's launch of the gate to `startedAt`, before any of the gate's code. The hook's shell opens a new output file right before it starts the gate, and the gate reads that file's modification time before it writes anything. It is null when the output is not a file or was written to after the start.
- `loadPerCore`: the host's one-minute load average per logical core when the line was written.
- `stages`: per stage, `ms` since `startedAt` and `cpuMs`, the CPU time the process had used by then.

| Stage                 | Reached when                                                       |
| --------------------- | ------------------------------------------------------------------ |
| `loaded`              | the gate's modules are loaded                                      |
| `entered`             | the CLI's own start is done and the gate's code runs               |
| `rule_change_checked` | Git said whether the commit changes an owner rule; a push has none |
| `roots_resolved`      | the checkout's roots are known                                     |
| `store_opened`        | the knowledge store is open                                        |
| `rules_read`          | the ledger is read into the rules in force                         |
| `decided`             | the gate settles its decision, or its check failed                 |
| `recorded`            | the store or the checkout's marker holds the check's record        |
| `finished`            | the gate's work is over, whether or not it could record the check  |

A stage whose time grew by more than its CPU time was waiting for that difference: for a disk, a lock, another process such as Git, or a free core. The line does not say which of these. Threads of the process can use CPU time side by side, so a small wait can be hidden, and a stage that shows none is not proof of none.

## What is missing means

- A stage that is absent was not reached: the check ended or failed before it.
- A line without `recorded` is a check that left no record: the store and the marker refused it, and the gate said so on its error output with the code `knowledge_gate_unrecorded`, or the store takes no such records yet. A held rule deletion has none either, because the commit did not run.
- A check with a `failed_open` record and no line never reached its end, or could not write the line. Where its time went is unknown, and a count says how many such checks there were.
- A gate that cannot write the line says so on its error output with the code `knowledge_gate_times_unwritten`. The check itself and its exit status stay as they were.
- A line that does not read was cut, such as by a disk that filled while it was written. Each line starts with its own line break, so the next one stays whole. A count says how many lines did not read; where those checks' time went is unknown. Empty lines are no lines.
- A gate run by hand, without a hook's claim, leaves no line.

## Privacy and size

The line holds no path, branch, session, agent, or repository name. The directory is readable by its owner only, and so is each file. The first line of a UTC day removes the files of days before the last 14, and removes nothing else in the directory.

Measured on 2026-12-27 on a copy of the owner's store (588 MB) on the owner's Mac, `lervo knowledge gate --action commit --claim` with and without the line, in alternation, at a load average of 32 to 33 on 10 cores, into a day's file that already held 5,000 lines:

| The gate's process      | Runs of each | Without the line | With the line |
| ----------------------- | ------------ | ---------------- | ------------- |
| Wall time, median / p95 | 40           | 328 / 644 ms     | 338 / 654 ms  |
| CPU time, median        | 40           | 280 ms           | 279 ms        |

The 10 ms of wall time falls after the decision; whether it is the line's cost or chance is unknown.

No command reports these files yet. The first installed day is read with a script and its counts are written into [the gate's own cost](agent-memory-performance.md#the-git-hook-gate).
