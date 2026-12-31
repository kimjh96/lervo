# ADR-0730: Let an agent hand Lervo a wait that outlives its session

Status: `accepted`
Decision date: 2026-12-05
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) ([waits](../../../specifications/knowledge/work-records/waits.md), "No agent action"), [Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md) ("When a session rests")
Amended by: [ADR-1085](repeated-calls/1085-call-an-agent-again-only-for-what-is-new-to-it.md)
Amended by: [ADR-1127](repeated-calls/1127-call-an-agent-for-a-result-beside-its-own-later-steps.md)
Amended by: [ADR-0980](looks/0980-read-only-the-repositories-where-something-may-have-moved.md)
Amended by: [ADR-1049](looks/1049-look-again-when-a-handed-programs-end-was-left-unwritten.md) (the core looks for an end its runner left unwritten)
Amended by: [ADR-0821](../../execution/providers/resource-limits/0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md)
Related: [ADR-0703](0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [turns the core starts](../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md)

## Context

An agent's long wait lives only inside its provider process. Juno's two-hour measurement and an agent's watch on its own pull request's checks (rule_0336b0ee) both run as the provider's background work. Since 2026-12-05 such work holds a session for 30 minutes at most. After that the session rests, and a session that rests for 10 minutes ends its provider together with that work (pli_80d8cda5). The product owner chose that, because 22 of 24 idle Claude processes held 3.3 to 6.1 GB each while they waited.

So when the wait would end, nothing is left to wake the agent:

- The measurement is killed with the provider and never ends.
- The core's own wait for background work (pli_cd30d7e1) lasts 60 minutes at most. After that, rule 2 calls the agent once more and then sends the record up. Nobody did anything wrong, and the work still climbs.
- The owner or the requester has to notice and prod the agent.

Yuna asked on 2026-12-05 (pli_ebdeedcc) that an agent can hand Lervo a wait for a process's exit, for its pull request's checks, or for a time. Lervo holds it while no provider runs and starts the agent's next turn when it is met.

Two earlier owner decisions bound the design:

- ADR-0700: "Nothing watches or asks", and "No part of this calls GitHub". Lervo must not poll a forge.
- The owner rejected `lervo work wait --pr <number>` on 2026-12-04. It named a tool Lervo must not depend on. An agent that forgot the command still went up.

## Decision

### 1. The agent hands the wait with one command

`lervo work wait` hands the turn's record a wait. It takes one of two forms:

- `lervo work wait --run [--within <duration>] -- <program> [<argument>...]`. Lervo runs the program apart from the session. The wait is met when the program exits.
- `lervo work wait --until <time>`. The wait is met at that time. `<time>` is a timestamp, or a duration from now such as `90m` or `2h`.

`<item-id>` may come first, as with the other work commands. Otherwise the record is the one the turn is for.

The three kinds Yuna named map onto these two forms:

| Kind                    | How the agent hands it                                                  |
| ----------------------- | ----------------------------------------------------------------------- |
| A process's exit        | `--run -- <the long command>`                                           |
| A pull request's checks | `--run -- <the agent's own watch>`, such as `gh pr checks 1234 --watch` |
| A time                  | `--until <time>`                                                        |

A pull request's checks are the agent's own watch, which rule_0336b0ee already allows. Lervo runs it and reads only its exit. It names no forge and asks none. So the owner's reason for rejecting `--pr` does not apply: Lervo depends on no tool, and the agent picks the program.

An agent that forgets the command loses nothing that works today. The core's own wait for background work still holds for 60 minutes, as before.

### 2. A handed wait holds the record without a provider

- **Refused when it is not the caller's move.** The record must be the caller's move as its worker, with no result. Otherwise the command fails with `work_not_yours`, as other work commands do, before anything runs.
- **Rule 2 does not judge.** While a handed wait holds, any end of the worker's turn on that record keeps the record with the worker: a normal end, a failed or cut-off one, or an interrupted one. Nobody is called, and nothing goes up.
- **No provider is held.** The program is not the provider's background work, so the session can rest. Its provider ends after 10 minutes of rest, as `ade-sessions.md` states.
- **One wait per record.** A new handed wait replaces the one that holds. The core's own wait for background work does not replace a handed wait, and the end of the session's background work does not end it.
- **It outlives a later turn.** A later call on the record, such as an answer or a sent-back result, starts a turn as usual. The handed wait still holds after it.
- **It answers the worker's own call.** The worker's own change can call it: ending the work its record waited for makes that record ready. When the worker then hands the record a run or time wait at that revision or later, the wait answers that call, and the call is not delivered. The wait's end calls the worker. Its own later move makes no call while a run or landed wait holds (pli_320abd04). Another party's change and the core's own wait are not affected. Only the last change's author is known, so a call an earlier change made is still delivered. A call that shows a result of the work under the record is delivered too: that result calls nobody by itself and rides on the record's call, and it is always another party's, since the worker's own work closes when it ends (Bora, #1459). Before, such a call woke Juno two minutes into a two-hour wait (pli_92c3e805).
- **Bounds.** A handed wait lasts 24 hours at most. `--within` defaults to 24 hours. `--until` must be at least one minute and at most 24 hours ahead. Handed waits do not count toward the three waits of the core's own wait. Each is the agent's explicit act, and each takes real time to end, so it cannot spin.

### 3. Lervo runs the program apart from the session

- **A runner, marked as Lervo's.** The command starts a small Lervo runner in its own process group. The runner carries `LERVO_BACKGROUND=1`. So the session host never ends it or what it starts when the provider ends (ADR-0703, decision 5). It runs before the CLI loads (pli_0a33418a).
- **The order.** The command checks the record first, so no program starts for work that is not the caller's. It then starts the runner and waits up to 10 seconds for it to say that the program started. Only then does it write the wait's start. When the runner cannot start, nothing is written, and the command fails with `work_wait_not_started`. When the start cannot be written, or the record changed meanwhile, the command stops the runner, which ends its program as below, and fails with `work_wait_unsaved` or the record's refusal. A program that ends before its wait is written leaves `exit.json`, which the core reads once the wait is written (decision 4).
- **What the runner keeps.** The runner's files live under the repository's Lervo state, in a directory for the wait (record ID and start time):
  - `runner.json`: the runner's process identity (host key, boot key, process number) and its start time, so a later process of the same number is never taken for it;
  - `output.log`: the program's standard output and standard error;
  - `exit.json`: the exit code or the signal, and when it ended. It is written before the record changes.
- **The program's own deadline.** At the wait's deadline the runner ends the program's process group with `SIGTERM`, and with `SIGKILL` 10 seconds later. The wait then ends as `timeout`.
- **Nobody waits any more.** Lervo started the program, so Lervo does not leave it running without anyone waiting for it (Bora, #1225). At each look at the records, the core asks the runner of every wait the records no longer hold to stop, with `SIGTERM`: its record left the worker, a new wait replaced it, or it was never written and a minute has passed since the runner started. The runner then ends the program's process group the same way, `SIGKILL` 10 seconds after `SIGTERM`, and writes `exit.json`. Its end changes no record. The core signals only a runner it knows alive by number and start time, and without `exit.json`, so no other process is signalled. It polls nothing: it reads the wait directories when it reads the run waits.
- **The end.** When the program exits, the runner writes `exit.json` and then the wait's end as `met`. The same write sets the record `ready` and calls the worker, as the end of background work does today.

### 4. The core starts the next turn, and never guesses an end

The core already watches the records and arms one timer for the next time records move. Both now cover handed waits.

- **A time wait** is met when the timer fires at its time.
- **A runner's end** reaches the core as a change to the records, and the core starts the worker's turn. A stopped session is resumed, as it is for any delivered turn.
- **A runner's end that was not written** (the store was busy, or the runner died after `exit.json`): each look at the records reads `exit.json` for every handed run wait that holds, and writes the end.
- **A runner that vanished.** When the runner is not alive and left no `exit.json`, the wait ends as `lost`. The core finds this at its next look at the records, and at the wait's deadline at the latest. A runner whose liveness the core cannot tell keeps its wait until the deadline. One minute past the deadline, a run wait without `exit.json` ends as `lost`.
- **Never a guessed pass.** Only `exit.json` or the time itself makes a wait `met` (rule_71ba2fb3). `lost` and `timeout` say plainly that the end was not seen.

The call says why it came:

| End       | What the worker reads                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------ |
| `met`     | The program exited with code N (or signal S). Its output is in `<path>`. Or: the time you handed came. |
| `timeout` | The program did not end within the time you gave, and Lervo ended it. Its output is in `<path>`.       |
| `lost`    | Lervo could not see how the program ended: its runner is gone. Check what it did before you go on.     |

### 5. The other ends are as they are today

- **The record leaves the worker** (a result, a question, a hand-over, a drop, or the owner's stop): the wait ends for good. The core stops a program still running at its next look at the records (decision 3), and its end changes nothing.
- **The owner's stop** holds the agent. A wait met meanwhile calls the worker only after the owner writes there again, as every call to a stopped agent does.
- **No core runs** when the wait is met: the end is in the records, and the next core delivers it.

## Events

`plan.work.waiting` gains the handed wait. Nothing new is written for the core's own wait, so events written before keep their meaning.

| Field                | Meaning                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `on`                 | `run` or `time` for a handed wait. Absent for the core's own wait for background work                             |
| `ended`              | Also `met` (its condition holds) and `lost` (its end could not be seen), for a handed wait only                   |
| `exitCode`, `signal` | With `ended: met` or `timeout` of a `run` wait: the program's exit code, or the signal that ended it; else absent |
| The rest             | As before: `itemId`, `agentId`, `workspaceId`, `since`, `until`, `revision`, `occurredAt`                         |

**Required fields.** Those of today's event. `on` is required on every event of a handed wait, at its start and at its end. `exitCode` and `signal` are both present, one of them null, on a `met` or `timeout` end of a `run` wait.

**Privacy.** IDs, times, an exit code, and a signal name. The event holds no program, argument, path, output, or text. The runner's files stay on the host, under the repository's Lervo state, and are never published.

**Failure meaning.**

- The start cannot be written: the runner and its program are stopped, and the command fails with `work_wait_unsaved`.
- The runner cannot start: nothing is written, and the command fails with `work_wait_not_started`.
- The runner's end cannot be written: `exit.json` stays, and the core's next look writes it.
- The runner vanishes without `exit.json`: `lost`, never `met`.
- A reader that does not know `on` reads a wait that holds until its deadline and judges by rule 2 as before. A reader whose schema refuses `met` or `lost` drops that end, so it reads the wait as held until its deadline too.

## Consequences

- Juno's two-hour measurement, handed with `--run`, ends with its exit code in the records. Juno's next turn starts with no provider held meanwhile and no person.
- A watch on an agent's own checks no longer dies with the provider. It ends the wait when the checks end, within the agent's own deadline.
- The record no longer climbs for a wait the agent declared. The agent decides how long to wait, up to 24 hours.
- A runner that vanishes changes no record, so the core notices it at its next look at the records, or at the deadline at the latest. An agent gives `--within` the time its program really needs, so that bound is short.
- The runner's files take disk space under the repository's Lervo state. Each wait's directory is small apart from `output.log`, which holds what the program printed. Each new run wait removes the directories that last changed more than 7 days before, so they stay bounded; no wait lasts more than a day.
- Lervo still calls no forge, and nothing polls. The only timer is for a known moment: a time, or a deadline.

## Verification

- `packages/repository-knowledge/test/work-record-handed-wait.test.ts`: a handed wait holds through a normal, failed, interrupted, and cut-off end without rule 2; `met`, `timeout`, and `lost` ends call the worker once and say why; the core's own wait neither replaces a handed wait nor ends it; a later call leaves it holding; it answers a call the worker's own last change made before it, and the wait's end calls the worker, while a call another party's change made, a call that shows another party's result under the record, a call made after it, and the core's own wait are delivered as before; the record leaving the worker ends it; handed waits do not count toward the three.
- `apps/cli/test/work-wait-runner.test.ts`: the runner runs a real program, keeps its output, writes `exit.json` and then the end with its exit code; it ends the program's whole process group at the deadline as `timeout`; it starts in a process group of its own with `LERVO_BACKGROUND=1`; the core reads an exit, a live runner, and a runner gone without an exit, and an unreadable exit never counts; a program nobody waits for ends with its group, by `SIGKILL` when it ignores `SIGTERM`; only a runner known alive by number and start time, and without an exit, is signalled.
- `apps/cli/test/work-command-wait.test.ts`: `lervo work wait --run` and `--until` hand a wait on the turn's record, and a run wait's end, written to the real records, calls the worker with the exit code; they refuse a record that is not the caller's move before any runner starts, a runner that cannot start, a time out of bounds, and both forms at once; `--pr` is still no option.
- `apps/cli/test/work-room.test.ts`: the core starts the worker's turn when a time wait comes and when a runner's end is written; it writes the end from `exit.json` when the runner could not; a dead runner without `exit.json` ends as `lost`; a runner whose liveness it cannot tell ends as `lost` a minute past the deadline; the session's own background work neither ends a handed wait nor lets the record go up; once the record leaves the worker or a new wait replaces the old one, the core asks the old runner to stop and calls nobody for it, while a runner whose wait is still being written is left a minute.
- After release: Juno's next two-hour measurement, handed with `lervo work wait --run`, ends with its record closed and no person in between.
