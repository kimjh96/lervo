# ADR-0892: Run a time-limited process through one owner

Status: `accepted`
Decision date: 2026-12-23
Amended by: [ADR-1194](1194-give-a-process-the-time-lervo-was-too-busy-to-read-it.md)
Related: [ADR-0509](../operations/storage/0509-install-the-sqlite-busy-handler-before-any-other-statement.md), the same shape for SQLite connections; `pli_b52029638a56d1ee8fe8e2ca`, `pli_8c095bd71acb32387d6c46cb`

## Context

Node's `execFile` takes a `timeout`. When it passes, Node closes the process's output first and stops the process second. If Lervo itself was blocked past the limit, that timer runs before the output is read. A process that had already answered and exited 0 then comes back as a success with empty output.

#2041 fixed this in the repository snapshot, where a lost Git answer was recorded as "outside a work tree". The same call was in 58 other source files under `apps` and `packages`. In 44 of them an empty success was a fact: no file changed, no path is ignored, no process uses this runtime, every path is gone. The other 14 refused an empty answer or read only the exit status.

A longer limit does not remove the fault. It only takes a longer block, and whether the timer's clock runs while the Mac sleeps was not checked.

## Decision

1. **`@lervo/bounded-process` owns running a process with a time limit.** It exports `execFile`, with the shape of Node's: the callback form, the `promisify` form with its `child`, and `stdout` and `stderr` on a rejection.
2. **The limit only stops the process.** An answer written before the stop is still read. A process that a stopped one started can keep the output open, so the output is cut one second after the stop. Output that was cut is an error with `killed` true, never an answer.
3. **Every asynchronous `execFile` with a `timeout` uses it**, the 14 harmless ones included, so one lint rule can hold the line. ESLint rejects a `timeout` property in a source file that imports `execFile` from `node:child_process`.
4. **Each caller keeps its limit and its reading of a failure.** A call without a limit, a `spawn`, and a call stopped by an `AbortSignal` stay on Node's API: an abort rejects, so it gives no false success.

## Rejected alternatives

- **Check for empty output in each caller.** Empty is a true answer to many of these questions, such as `git status` in a clean checkout, so a caller cannot tell the two apart.
- **Fix only the 44 files.** The next caller would copy the unsafe form from one of the 14.

## Consequences

- A call that passes its limit can take up to one second longer than before, only when a child process holds the output open.
- A process that wrote its whole answer and exited 0, while a child it started keeps the output open for more than one second past the limit, was a success and is now an error with `killed` true. Whether more output was coming cannot be known, so the answer is not passed on as complete.
- A caller that turns every error into an empty answer still does so. This decision removes the false success, not that reading.
- The lint rule does not see a dynamic `import("node:child_process")`. One file used it and now imports the owner. Synchronous calls and `scripts/` are outside this decision.
- What blocks the process for that long is a separate question (`pli_fbae14b875616cc0ecdf8abc`).
- `packages/bounded-process/test/exec-file.test.ts` blocks its own process past the limit and checks both forms, the process's own failure, cut output, and that an ended call leaves no timer.
