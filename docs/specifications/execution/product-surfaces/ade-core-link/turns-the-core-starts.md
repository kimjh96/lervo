# Turns the core starts

Status: `proposed`
As of: 2026-12-02

Part of the [core link](../ade-core-link.md), for [ADR-0700](../../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md).

## Why

A turn for an agent used to ride the answer to something a session wrote. While every agent was idle there was no answer, so work that became ready, such as after a usage limit reset or a restart, did not start until somebody wrote.

## Messages

| Message       | From         | Fields                         | Meaning                                                        |
| ------------- | ------------ | ------------------------------ | -------------------------------------------------------------- |
| `turns.watch` | session host | `id`                           | Send me each turn you start by yourself. Answer: `core.result` |
| `core.turns`  | core         | `deliveries`, 1 to 16, no `id` | Start these turns, as if a decoder's answer carried them       |

A delivery has the fields it already has: `deliveryId`, `workspaceId`, `agentId`, `sessionId` (null: the agent joins), and `text`.

## Rules

1. **Asked for first.** The session host sends `turns.watch` only to a core whose `workspace.list` advertises it, once per resident process. The core writes `core.turns` only after that, because an older session host ends the link on a message it does not know.
2. **What already waits comes at once.** On `turns.watch` the core sends every turn that is due and not delivered yet. `core.turns` may come before the answer.
3. **One turn, one ID.** A `deliveryId` comes from the record and its revision, so the same turn always has the same one. The session host performs an ID once, as it does now. A turn it could not write is forgotten as now, so the core's next offer performs it.
4. **Delivered means sent.** The core takes a turn as delivered when the session host sends it with `decoder.send` and its `deliveryId`, and not when `core.turns` was written. Until then it offers it again on the next `turns.watch`, on the next decoder answer, and when another turn becomes due.
5. **A stopped agent is never sent.** The core leaves out every turn of an agent the owner stopped in that conversation, until the owner writes there. A turn that waits in the session host when the owner presses stop is dropped there, not written, and reported as not written.
6. **No polling.** Neither side asks again on a timer.
7. **An older session host** never asks. Its turns still ride decoder answers, and the owner's list shows those that wait with nobody writing.

## Failure meaning

- The link ends: both sides start over, and the session host asks again.
- `command_unsupported`: this core starts no turns by itself.

## Privacy

`text` is what a delivered turn already carries. Nothing new crosses the link.
