# `room.exchange.held`

Nothing writes this event since [ADR-0700](../../../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md); what a store holds stays readable.

In [Lervo ADE rooms](../../../product-surfaces/ade-rooms.md), a delivery between agents that the exchange's window cannot take, or that a stopped loop keeps, waits instead of being dropped (the exchange's bounds, [ADR-0697](../../../../../decisions/coordination/conversations/agent-organization/0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md)). Schema 21 adds this event, which records one held delivery. Schemas 1 through 20 reject the type.

## Fields

All seven fields are required, and no other key is kept: the payload screen drops any other field before validation.

- `workspaceId`: the conversation, `wsp_` and 24 hex digits.
- `fromAgentId` and `toAgentId`: the sender and the recipient.
- `reason`: `window` when the window of 48 in 10 minutes was full, `loop` or `depth` when a stopped loop keeps it.
- `waitingCount`: the messages waiting in the conversation after this one was held, held in full and counted, an integer from 1 to 10,000.
- `coalesced`: true when the recipient's oldest held messages merged into a count to make room for this one.
- `occurredAt`: when the delivery was held.

## Envelope

As for [`room.exchange.paused`](room-exchange-paused.md), with `schemaVersion: 21`. It carries no message text, display name, or digest of the message.

## Failure meaning

- A writer below schema 21 skips this event and keeps every other room record.
- A held delivery is not lost: its mention was recorded and its answer owed when it was held, and it goes out as [`room.exchange.released`](room-exchange-released.md) records.
- A payload outside this closed shape is refused.
