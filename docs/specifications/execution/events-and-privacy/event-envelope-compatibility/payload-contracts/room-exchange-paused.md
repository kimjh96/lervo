# `room.exchange.paused`

In [Lervo ADE rooms](../../../product-surfaces/ade-rooms.md), the exchange's bounds hold agent-to-agent deliveries instead of dropping them ([the exchange's bounds](../../../product-surfaces/ade-rooms/exchange-bounds.md)). Schema 15 adds this event. Since [ADR-0697](../../../../../decisions/coordination/conversations/agent-organization/0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md) on 2026-12-02 it records that a loop was detected in a conversation: 6 or more turns without progress among agents who talk back and forth, as [ADR-0699](../../../../../decisions/coordination/conversations/agent-organization/exchange-bounds/0699-judge-a-loop-by-turns-that-change-nothing.md) counts them, or a chain deeper than 24. Before then it recorded a latched pause at the exchange budget. The loop's deliveries are held, and nothing was lost. Schemas 1 through 14 reject the type.

## Fields

All five fields are required, and no other key is kept: the payload screen drops any other field before validation.

- `workspaceId`: the conversation, `wsp_` and 24 hex digits.
- `agentTurnCount`: the loop's turns, an integer from 0 to 1,000.
- `limit`: the bound the loop reached, an integer from 1 to 1,000: 6, or 2 for each of the loop's agents when that is more, or the depth bound, 24. Before ADR-0697 it was the exchange budget in force.
- `openerAgentId`: the first agent the loop's summary went to, the product owner or else the lead, or null when the team has neither. Before ADR-0697 it was the agent whose turn the owner started.
- `occurredAt`: when the loop stopped.

## Envelope

The resident core records the event, never the ADE, in the registered repository's store, as it records the hosted session events. A workspace's worktree selects no writer of its own. The envelope has:

- `schemaVersion: 15` and `actor.kind: system`;
- `runId` `run_room_<key>` and `sessionId` `ses_room_<key>`, where `<key>` is the first 24 hex digits of the SHA-256 of the `workspaceId`. Every room event of one conversation shares this run and session.

It carries no message text or display name. Readers shipped first. [ADR-0650](../../../../../decisions/distribution/0650-raise-the-event-writer-target-to-schema-16-after-its-readers.md) raises the automatic writer target to 16, so a room writer records the event once the repository's writer selects 15 or later.

## Failure meaning

- The writer records the event only at schema 15 or later.
- A stopped loop is not a failure of the work. Its deliveries are held ([`room.exchange.held`](room-exchange-held.md)) until a decider or the owner resumes it ([`room.exchange.released`](room-exchange-released.md)), and nothing waits on the owner. No mention records [`room.mention.failed`](room-mention-failed.md) for it.
- A payload outside this closed shape is refused, and the envelope refuses the type below schema 15.
