# ADR-1220: Keep the log of judgment calls open in the process that serves hooks

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0875](../../../knowledge/store/turn-judgment/0875-record-each-judgment-calls-tokens-and-report-them-beside-the-agents.md) (how a line reaches the day's file)
Related: [ADR-1207](1207-write-a-file-only-when-something-changed-and-keep-a-busy-one-open.md) (the goal and the first step), [ADR-1212](1212-keep-a-served-hooks-knowledge-stores-open.md) and [ADR-1217](1217-keep-a-sessions-delivery-state-and-send-backs-in-one-database-each.md) (the second and third steps), `pli_aa437c7d2b4ddff5559a3c02`

## Context

Each provider call that judges a session's words adds two lines to the day's file, one when it starts and one when it ends (ADR-0875). Each line opened the file and closed it, and macOS reports a written file to its file event service at every close. In the samples of ADR-1207's measure this log was 0.21 of Lervo's 4.75 rounds a second.

Both lines are needed: a call whose process was ended still shows that it was made.

## Decision

1. **A process that serves hooks keeps the day's file open** and adds each line to it (`packages/repository-knowledge-runtime/src/kept-append-file.ts`). It closes the file when it ends. A hook in a process of its own opens and closes the file as before.
2. **A line is one synchronous write at the file's end**, so lines of several processes stand whole beside each other, and no file is in use when the keeper closes it. What the file holds and how it is read did not change.
3. **The path is looked at before each line.** A file that was removed or replaced is opened anew. A link there is refused.
4. **The kept databases of ADR-1217 and this log share one keeper** (`packages/repository-knowledge-runtime/src/kept-open-files.ts`): both are held by path, opened anew when another file stands there, and bounded by the last use.

## Alternatives

- **One line for each call, written at its end.** A call whose process was ended would leave nothing, and its cost would be missing without a trace.
- **Collect lines and write them together.** An ended process loses what it collected.
- **Rows in a database.** It gives the same number of rounds and changes what reads the file.

## Consequences

One script recorded 20 calls, 40 lines 0.1 seconds apart, twice each way, side by side, at a load of about 42.

|                                 | Before     | Kept open  | Opened each time |
| ------------------------------- | ---------- | ---------- | ---------------- |
| Rounds of file events           | 39, 39     | 1, 1       | 39, 39           |
| Median time of a line, ms       | 0.57, 0.57 | 0.50, 0.35 | 0.41, 0.50       |
| Calls read back, each with both | 20, 20     | 20, 20     | 20, 20           |

- Writing processes were ended 24 times: of 4,749 lines they had answered for, none was missing and none did not read.
- **The goal is not shown to be reached.** With the third and this step taken out of the samples, Lervo's share is 3.66 rounds a second, or 3.19 by the other way of counting. The goal is 3.2. An installed day decides (`pli_c5218330`).
- A serving process holds up to four of these files open. A day's file stays open until four others were used or the process ends, so one that the retention removed keeps its space until then.

## Verification

- `packages/repository-knowledge-runtime/test/kept-append-file.test.ts`: a kept file is opened once and adds beside what others add; it is opened anew when it was removed or replaced; the fifth closes the one unused the longest; a link is refused.
- `packages/repository-knowledge-runtime/test/judgment-call-record.test.ts`: 50 calls at once through one open file keep both their lines.
- `apps/cli/test/terminal-kept-knowledge-stores.test.ts`: served hooks hold the log open from one hook to the next, and closing the stores closes it.
