# ADR-1114: Name the step and the error of every resident failure

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0465](../../documents/0465-commit-settled-knowledge-documents-at-batch-boundaries.md) (what a failure without a Lervo code tells)
Related: [ADR-0555](../../../execution/applications/0555-keep-operating-signals-visible-and-honest.md), `pli_8546309e`

## Context

From 2026-12-28 to 13:00 UTC on 2026-12-29 the log of the installed knowledge host got 27 lines `Knowledge convergence failed in <root>: unclassified_failure`. None says what failed.

- Twelve steps report to one failure callback, and its subject was optional. A step that gave none was written as failed convergence: the check of agents' memory, the comparison of decision records, retention, a file watch, and others beside the cycles.
- A code that Lervo does not define became `unclassified_failure`, and the error's own name and code were dropped with its message. SQLite's lock contention, a missing file, and a mistake in Lervo's code read alike.

## Decision

1. **Every report names its step.** The subject is a required argument of the callback, so a new reporter that names none does not compile. The log line starts with that step's own text. `Knowledge convergence failed` now means a failed cycle only.
2. **A failure without a Lervo code tells its names.** Its detail holds the error's name, its system code, SQLite's result code, the signal that ended a process, and the first named function outside Node that threw it, and then the same for the error it gives as its cause. Each is kept only when it has the form of a name, and the whole detail ends at the 300 characters that the private state keeps. A failure of the health refresh crosses from its own process with all of these.
3. **A message still never enters.** ADR-0465's limit stays: only a typed Lervo failure tells its message. The function is read from the stack after the message, because a message can hold any line. A stack that does not hold the message names no function.
4. The code stays `unclassified_failure`, so what counts it goes on.

## Rejected alternatives

- **Write the message.** A native or provider error can hold paths outside the repository or a provider's words.
- **Add each system code to the known ones.** The list would grow with each one seen, and one never seen would again say nothing.
- **Keep the default subject and name the steps seen so far.** The next step without a name would again read as convergence.

## Consequences

- A count of convergence failures from the log before and after this change does not compare: failures of the other steps leave it.
- A detail names functions of Lervo's code, which can be renamed. It is for a reader, and nothing decides by it.
- What the 27 lines were is still unknown. The first installed day with this change tells it for new ones.
