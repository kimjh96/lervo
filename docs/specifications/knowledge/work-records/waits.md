# Waiting on one's own pull request

Status: `planned`
As of: 2026-12-04

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). Owner rule rule_0336b0ee lets an agent wait for its own pull request's checks with a background watch: the agent ends its turn while the watch runs, and the watch ends when the checks end. Rule 2 reads a turn that ends without a result as stopped work, so such a record was called again ("Your last turn ended without a result") and then went up to its requester. The core held such an end only in memory, and only while the provider reported the watch. A wait is recorded instead (pli_7a000996).

## The command

```text
lervo work wait [<item-id>] --pr <number> [--minutes <1-60>]
```

The worker runs it before it ends the turn, while the record is its move and has no result. Without `<item-id>` it means the record the turn is for. Without `--minutes` the wait lasts 60 minutes. It is refused with `work_not_yours` for anyone else, with `work_you_are_stopped` while the owner's stop holds, and with `work_waits_spent` once the record has had three waits.

## While it holds

- The turn that declared it ends normally, and rule 2 does not judge that end. The record stays with the worker. Nobody is called, and nothing goes up.
- `lervo work list` and the turn's work lines show the record under "Waiting:" as "waiting for PR #12 checks".
- The room text tells agents with a worktree to run the command before ending a turn while their watch runs.

A turn declared the wait when it started at or before the wait's `since`, or when the core did not see it start.

## How it ends

| What happens                                                                                      | Then                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The watch ends: nothing the turn left running in the background still runs, and no new turn began | The worker is called once: "Your watch on PR #12 checks ended." `again` does not change, so the wake is not a step of rule 2                                                                                                                                    |
| The watch ends while a later turn of the worker already runs                                      | The wait ends and nobody is called. Rule 2 judges that turn's end                                                                                                                                                                                               |
| A later turn for the record ends, or a turn ends failed, interrupted, or cut off                  | The wait ends, and rule 2 judges that end as before                                                                                                                                                                                                             |
| The deadline passes                                                                               | The time waited counts as a turn that brought nothing: the worker gets the record once more, or it goes one step up if it already had. The call says the wait ran out. When work under the record is open, or a call on it is still to come, the wait only ends |
| The record leaves the worker: a result, a question, a hand-over, a drop, or the owner's stop      | The wait ends for good. A send-back or an answer that brings the record back finds no wait                                                                                                                                                                      |
| A later call on the record reaches the worker                                                     | The wait ends. It was for the turn before, and rule 2 judges the new turn's end                                                                                                                                                                                 |

## Bounds

- One wait holds on a record. A new one replaces it.
- A record has at most three waits in all. This is the one count in work records: without it, a watch that ends at once could wake its worker forever. After the third, rule 2 judges every end.
- A wait lasts at most 60 minutes. Its deadline is the second timer beside a usage limit's reset time. The core sets one timer for the earliest of them, and each look at the records ends a wait whose deadline passed.

## The event

`plan.work.waiting` is written when a wait begins, and again with `ended` set when the watch, the deadline, or a turn's end ends it. When the record leaves the worker, or a later call on it reaches the worker, the fold ends the wait and nothing is written. A call says why it came from the wait only when `revision` names its revision.

| Field                    | Meaning                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `itemId`                 | The record                                                                                                                    |
| `agentId`, `workspaceId` | The worker and its conversation                                                                                               |
| `pullRequest`            | The pull request's number                                                                                                     |
| `since`, `until`         | When the wait began, and its deadline                                                                                         |
| `ended`                  | `null` when it began; else `watch`, `timeout`, or `turn`                                                                      |
| `revision`               | When it began, the record's revision; when it ended, the revision its own change left, or `null` when the end changed nothing |
| `occurredAt`             | When it was written                                                                                                           |

**Privacy.** Numbers, IDs, and times only. It holds no title, branch, URL, check name, or check output.

**Failure meaning.**

- A wait that cannot be written fails the command, and rule 2 judges the turn's end as before.
- An end that cannot be written at the deadline leaves the wait held and shown; the next look at the records tries again.
- A core that restarts while a turn's end waited in memory for its watch loses that end. The wait still holds in the records, and its deadline ends it.
- A reader that does not know the event reads no wait, and judges by rule 2 as before.

**Provider neutrality.** The command and the event name no provider. The watch's end is the adapter contract's report of background tasks; Claude Code gives it as `background_tasks_changed`. A provider that reports none leaves the deadline and the worker's next turn.

## Tests

- `packages/repository-knowledge/test/work-record-wait.test.ts`: the record is not sent up while the wait holds, the watch's end wakes the worker, and rule 2 sends it up after the deadline.
- `apps/cli/test/work-room.test.ts` ("watched wait"): the same through the core, with the call texts.
- `apps/cli/test/work-command.test.ts`: who may wait, the bounds of `--pr` and `--minutes`, the list line, and `work_waits_spent`.
