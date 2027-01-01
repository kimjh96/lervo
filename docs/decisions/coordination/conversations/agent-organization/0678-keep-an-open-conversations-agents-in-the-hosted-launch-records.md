# ADR-0678: Keep an open conversation's agents in the hosted launch records

Status: `accepted`
Decision date: 2026-11-29
Amends: [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md) ("Launch descriptor record", "Retiring")
Amended by: [ADR-0869](../../work-records/0869-close-the-places-agents-left.md)
Related: [ADR-0661](0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md), [ADR-0670](0670-let-a-lead-send-work-between-its-own-conversations.md)

## Context

The host keeps one record per hosted launch in `hosted-launches.json`. Each record is the only place that ties a session to its conversation (ADR-0661). Until now the host kept the newest 256 records, whatever they were.

Every launch appends a record, and resuming a session appends one too. On 2026-11-29 the file held 256 records covering four hours. Only 69 sessions were behind them, and Haru alone had 15 records.

- The axli lead's oldest kept record was at index 146, so `workspace.list` dropped Haru, Kian, and Iris from the conversation (fixed separately).
- Kian's only record was at index 43, next in line to drop. After that, the core would no longer know Kian as a member of the conversation. Kian's next mention would join as a newcomer, in a new worktree with no context.

The bound protected the file's size, not the conversations. Nothing told an open conversation's records from a retired one's.

## Decision

- **One record per session.** On every write, Lervo keeps only the last record of each session: the same workspace, session, agent, access, and `room`. Every reader looks up a session's newest record, and that record carries what the earlier ones held: the original `listedAt` and the lead's `participants`.
- **Retirement marks the records.** `lervo workspace retire` sets `retiredAt` on every record of the workspace it removes. It does the same for each member workspace it retires with the conversation.
- **Past the bound, the oldest records still leave first, with one exception.** The last record of each agent's place in a conversation that is not retired never leaves. A place is the conversation and the workspace the agent works in there.
  - A member's older session in the same workspace leaves.
  - A member's session in another workspace of the same conversation stays, such as Haru's earlier workspace. Retiring the conversation reads those records to find and remove that worktree. Nothing else reads it: `workspace.list` and `room.join` take each agent's newest record in the conversation.
- **The bound stays 256.** More than 256 protected places takes conversations that were never retired. Past that, open conversations' records leave too:
  - members' records first, the least recently active conversation's first;
  - leads' records only after every member's, so a conversation stays listed to the last.
- **A lost record leaves a note.** Each open conversation's record that leaves this way is noted in `hosted-launch-evictions.json` beside the records, owner-only (mode 0600). The file is `{schemaVersion: 1, evictions}` and keeps the newest 32 notes.
  - Each note is `{at, conversationId, workspaceId, agentId, lead}`: identifiers only, as in the records.
  - When a member goes missing from a conversation again, the note names the cause.
  - A note that cannot be written never fails the launch that caused it. The records are already written, and only the trace is lost.
- **One writer at a time.** Writes take the same kernel-held lock beside the file that the pending sends use (ADR-0670). Before this change, two processes launching at once could each read the file and write it back, and one launch's record was lost.

## Mixed versions and rollback

- `retiredAt` is the only new field. Lervo 0.73.0 and earlier accept records with fields they do not know and write them back unchanged. The reader side therefore needs no separate release.
- An older writer appends without the lock and keeps the newest 256. On the 2026-11-29 file the new rule leaves 64 records (84 KB). An older writer would need 192 more launches before it dropped a kept record. The next write by a current writer compacts the file again.
- A host that stays on an older writer for those 192 launches loses member records exactly as before this change. Concurrent writes without the lock are the same.

## Consequences

- A busy host no longer forgets who belongs to an open conversation. The file shrinks from one record per launch to one per session.
- Records of conversations retired before this change carry no `retiredAt`. They count as open until whole-conversation eviction removes them, least active first.
- A record whose workspace was removed without `lervo workspace retire` also counts as open. It leaves the same way.
