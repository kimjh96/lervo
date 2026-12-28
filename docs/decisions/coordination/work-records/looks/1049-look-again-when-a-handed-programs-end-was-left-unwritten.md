# ADR-1049: Look again when a handed program's end was left unwritten

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0980](0980-read-only-the-repositories-where-something-may-have-moved.md) (decision 1: one more thing ends a rest; decision 4: a run wait's end that could not be written asks for a look)
Amends: [ADR-0730](../0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) ("the core's next look writes it": the core now looks for it)
Related: [waits](../../../../specifications/knowledge/work-records/waits.md), `pli_047ccad0`

## Context

A runner whose program ended writes `exit.json`, and then asks the CLI that started it to write the wait's end in the records. When that write is refused, the file stays and the core's next look writes the end. ADR-0730 counted on a next look. Since ADR-0980 a look comes only when something asks for it, and nothing did.

Orin reproduced it while reviewing the CLI 0.107.0 release. A runner of an older CLI ended after the upgrade, its `wait-end` was refused, and the wait stayed open for 23 minutes, until another record changed. In a repository where nothing changes, it stays open until a minute past its deadline, which can be 24 hours later. The worker is not called in that time.

The file is there when the program ends. Nothing told the core.

## Decision

1. While the app asks the core for turns, the core watches the directory of each run wait that holds. `apps/cli/src/work-run-ends-watch.ts` owns the watches. Each look that reads a repository names the run waits that hold there, before it reads their files. A new one is watched, and one that no longer holds is dropped.
2. When `exit.json` changes, or something whose name is not known, the core checks once, 10 seconds later, that the file is there. If it is and the wait still holds, the core asks for a look, and the repository's rest is over. `RUN_END_WRITTEN_WITHIN_MS` holds the number. A runner tries its own write at 0, 1, and 4 seconds, so an end it writes itself costs no look for the file.
3. The system can begin to watch a moment after it is asked. So the core also checks the file once, 10 seconds after a watch begins. This finds a file that was written in between.
4. When a look read an end and could not write it, the core asks for another look 10 seconds later, one for each repository at a time. This goes on until the write succeeds. The end at the deadline is a write to the same records, so while no write succeeds the deadline does not stop it.
5. A directory that cannot be watched is reported on the core's error log as `work_run_end_unwatched` with its error. The one check of decision 3 still runs. A directory or file that is absent is not reported: a program that still runs has no exit file.

A runner that is gone without `exit.json` leaves nothing to see. It is found as before: at a look that asks about what is outside the records, and at the latest a minute past the deadline.

### What it costs

`fs.watch` was measured once on the owner's Mac, with Node 26:

- Files renamed into a directory 0, 1, 5, 20, 100, and 500 ms after the watch began were seen 71 of 72 times. The miss, at 1 ms, is why decision 3 exists.
- Opening 45 watches took 2.2 ms, and the process used 5.4 ms of CPU in the 1.5 seconds after. Closing them used 9.6 ms.
- A program that wrote to its log for 4 seconds caused one event and 2.0 ms of CPU.

A look whose write finds the records locked waits for the lock before it gives up. Bora held the store locked for 30 seconds in one run on a busy host: the core made three looks, one took 5.2 seconds, and the end was written 9 seconds after the lock was gone. A look tries the ended waits of a repository one after another, so several of them wait longer. How long was not measured.

## Rejected alternatives

- **Look at every held run wait on a timer.** It would find a dead runner too, but a look would run on a cadence for as long as any program runs, which ADR-0980 avoids.
- **Let the runner keep trying.** The runner that fails is one an older CLI started. What a new release changes in it never reaches the runners that need it.
- **Make every CLI accept the writes of older ones.** It cures one refusal. A full disk, a locked store, or a runner killed between the two writes leaves the same file.

## Consequences

- An end whose file is there is written about 10 seconds after the program ended, also where no record changes.
- The core holds one watch for each run wait that holds, and drops all of them when the app stops asking.
- A write that keeps failing causes one look every 10 seconds, each logged as `work_look`, until it succeeds, also after the deadline. When the records stay locked, each of those looks takes about 5 seconds for one ended wait.

## Verification

- `work-run-ends-watch.test.ts`: when a file asks for a look and when it does not, a file written before the watch began, a wait that ended meanwhile, another try after a failed write, what a stop leaves, and a directory that cannot be watched. One test hears of the file from the system's own watch, after the check of decision 3 found none. It checks what the look tells of the waits it reads. With the real registry, store, and file system, a wait in a repository where nothing changes ends after its `exit.json` appears, and the watches stop with the app.

Not measured yet in the installed product. After a release with this decision, runners that an older CLI started are left to end, and their waits' ends are compared with the times in `exit.json` (`pli_047ccad0`).
