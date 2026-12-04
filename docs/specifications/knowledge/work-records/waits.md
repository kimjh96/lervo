# A turn that waits for what it started

Status: `planned`
As of: 2026-12-04

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). Owner rule rule_0336b0ee lets an agent wait for its own checks with a background watch: it ends its turn while the watch runs, and the watch ends when the checks end. Rule 2 reads a turn that ends without a result as stopped work. So such a turn was called again ("Your last turn ended without a result"), and then went up to its requester.

The core already sees that a turn ended while commands or subagents it started still run. It held such an end in memory and judged it when that work ended, but by rule 2, so the wake counted as a step toward going up. It also lost the end on a restart, and nothing bounded the wait (pli_cd30d7e1).

## No agent action

The agent does nothing to wait. Lervo has no command for it, and records no tool, pull request, or check. An earlier design had the agent run `lervo work wait --pr <number>`. The owner rejected it: it named a tool Lervo must not depend on, and an agent that forgot the command still went up. It is removed.

## When a turn waits

A turn waits when it ends normally while what it started still runs, as the provider reports it ([turns the core starts](../../execution/product-surfaces/ade-core-link/turns-the-core-starts.md)). The core then writes the wait in the same write as the turn's names, before the end is judged. It writes it only for a record that is the turn's agent's move as its worker, without a result, and that has had fewer than three waits. Otherwise the end is judged by rule 2 when that work ends, as before.

While the wait holds:

- Rule 2 does not judge the end. The record stays with the worker. Nobody is called, and nothing goes up.
- The turn's names are judged on the records as the wait leaves them, so a name the end would have called by going up is not backed.
- `lervo work list` and the turn's work lines show the record under "Waiting:" as "waits for what your last turn left running".

## How it ends

| What happens                                                                                 | Then                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What the turn started ends, and no new turn of the session began                             | The end is judged now. The worker is called once: "What your last turn left running has ended." `again` does not change, so the wake is not a step of rule 2                                                                                                                                       |
| What the turn started ends while a turn of the worker already runs                           | Each wait of that agent in that conversation ends. The record of the running turn is not called, because rule 2 judges that turn's end, which may wait again. Every other waiting record is woken once, and its call waits for the running turn to end (Bora, #1057)                               |
| A later turn's end for the record, or a failed, interrupted, or cut-off end                  | The wait ends, and rule 2 judges that end as before                                                                                                                                                                                                                                                |
| The deadline passes, 60 minutes after the end                                                | The time waited counts as a turn that brought nothing: the worker gets the record once more, or it goes one step up if it already had. The call says that what the turn left running did not end in time. When work under the record is open, or a call on it is still to come, the wait only ends |
| The record leaves the worker: a result, a question, a hand-over, a drop, or the owner's stop | The wait ends for good. A send-back or an answer that brings the record back finds no wait                                                                                                                                                                                                         |
| A later call on the record reaches the worker                                                | The wait ends. It was for the turn before, and rule 2 judges the new turn's end                                                                                                                                                                                                                    |

When what a session started ends, every wait of that agent in that conversation ends with it, not only the one of the end held last: a turn on the owner's words may have come between. The end the wait was for is judged once. When its wait ended already, by the deadline, a later call, or a later turn, the end of what it started changes nothing. A session's calls go out while the records hold its end's wait; they wait only for a held end the records do not hold as a wait, until what it started ends ([reach](reach.md)).

## Bounds

- One wait holds on a record. A new one replaces it.
- A record has at most three waits in all. This is the one count in work records: without it, a turn that always leaves something running could be woken forever. After the third, rule 2 judges every end when what it started ends.
- A wait lasts 60 minutes at most. Its deadline is the second timer beside a usage limit's reset time. The core sets one timer for the earliest of them, and each look at the records ends a wait whose deadline passed.

## The event

`plan.work.waiting` is written by the core when a wait begins, and again with `ended` set when the end of what the turn started, the deadline, or a later turn's end ends it. When the record leaves the worker, or a later call on it reaches the worker, the fold ends the wait and nothing is written. A written end replaces one the fold inferred for the same wait.

| Field                    | Meaning                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `itemId`                 | The record                                                                                                               |
| `agentId`, `workspaceId` | The worker and its conversation                                                                                          |
| `since`, `until`         | When the turn's end arrived, and the deadline                                                                            |
| `ended`                  | `null` when it began; else `watch`, `timeout`, or `turn`                                                                 |
| `revision`               | When it began, the record's revision; when it ended, the revision its own change left, or `null` when it changed nothing |
| `occurredAt`             | When it was written                                                                                                      |

A call says why it came from the wait only when `revision` names its revision.

**Privacy.** IDs and times only. It holds no command, tool, URL, output, or text.

**Failure meaning.**

- A wait that cannot be written fails the names write with it, and the end stays held in memory. It is judged by rule 2 when what the turn started ends, as before.
- An end that cannot be written at the deadline leaves the wait held and shown; the next look at the records tries again.
- A core that restarts while an end waited in memory loses that end. The wait still holds in the records, and its deadline ends it.
- A reader that does not know the event reads no wait, and judges by rule 2 as before. Events written by CLI 0.82.0 also carry `pullRequest`, which readers ignore.

**Provider neutrality.** The event names no provider. What a turn left running is the adapter contract's report of background tasks; Claude Code gives it as `background_tasks_changed`. A provider that reports none starts no wait.

## Tests

- `packages/repository-knowledge/test/work-record-wait.test.ts`: the wait holds without agent action, the end of the work wakes the worker once, the deadline applies rule 2 and then nothing more, a later turn or call ends it, the record leaving ends it for good, and the bounds.
- `apps/cli/test/work-room.test.ts`: today's cases. Haru's turn waited for its watch twice and was woken twice without going up, and then the deadline judged it. Noel's watch notice started the next turn before the watch's end was told, and that turn waited too.
- `apps/cli/test/work-command.test.ts`: `lervo work wait` is no command, and the list shows a turn that waits.
