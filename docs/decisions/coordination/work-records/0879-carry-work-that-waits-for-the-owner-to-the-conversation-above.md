# ADR-0879: Carry work that waits for the owner to the conversation above

Status: `accepted`
Decision date: 2026-12-22
Related: [ADR-0666](../conversations/agent-organization/0666-let-a-conversation-hold-sub-conversations.md), [ADR-0670](../conversations/agent-organization/0670-let-a-lead-send-work-between-its-own-conversations.md), [ADR-0700](0700-call-agents-only-when-work-changes.md), [ADR-0703](0703-let-nothing-of-lervos-keep-a-finished-worktree.md) ([closing](../../../specifications/knowledge/work-records/closing.md))

## Context

A sub-conversation closes once its work has ended. A question that waited for the owner's answer kept it open, and so did the record the question was about, because a removed conversation leaves its session as the worker and no answer can reach it.

We read the records of the four sub-conversations that stayed in the owner's list on 2026-12-22. In two of them every open record waited for the owner: a question, the work above it, and work after that. No agent had anything left to do there. The other two held work an agent still had to finish.

The records were bound to the place where the question was asked, while the question belongs to the agent. Hiding such a conversation would leave its session and its worktree in place.

## Decision

1. **A record rests with the owner when only the owner's word can move it.** The owner holds it, or its worker waits only for records that rest, or it is a result shown with a record that rests. Work the owner stopped, a call still to come, and a wait its worker handed Lervo do not rest.
2. **Records that rest do not keep a sub-conversation open** when an open conversation is above it and each of their agents there is not gone. Otherwise the earlier rule holds.
3. **When the finished conversation closes, its open records go on with the same agents in the nearest open conversation above.** The move is one write by Lervo with the cause `gone`. The records stay open, so the owner's answer reaches the agent there.
4. **What was said on those records is kept before anything is removed.** A session's transcript cannot be read once its worktree is gone, and Lervo's own move says nothing. So the close first keeps the words of each record's last change with the record, and the calls that follow carry them. When the words cannot be written, nothing closes.
5. **An owner who removes a conversation still hands its records back** to whoever asked, as before.
6. **Nothing is filtered from a list.** A conversation leaves the list because it closed.

## Consequences

- A question outlives the conversation it was asked in, and its answer starts the agent in the conversation above, which never asked it. Its call therefore shows the question, its words, and the closed conversation with its branch. Only the call that the answer makes shows them, and words kept at a close speak for a record only until something other than a move by Lervo changes it.
- The owner's delegate is called once more on each question that moves, since its revision is new. That call carries the asking agent's words again.
- A closed conversation may have no record that names it as its worker's any more. Its agent's `gone` hold says it had work, so a worktree that was left is still tried again.
- No event, record field, or cause is new. The fold derives two maps from the events it already reads: the place of the change each call gave (`calledPlace`) and the revision of each record's last change that was not such a move (`actedRevision`). The host's words file gains the optional `closed` field. A reader from before this change folds the same records.
