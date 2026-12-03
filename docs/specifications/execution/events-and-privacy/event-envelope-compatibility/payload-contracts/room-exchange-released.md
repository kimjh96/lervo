# `room.exchange.released`

Nothing writes this event since [ADR-0700](../../../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md); what a store holds stays readable.

In [Lervo ADE rooms](../../../product-surfaces/ade-rooms.md), held deliveries go out as one batch for each recipient once the exchange's window slides or a stopped loop resumes (the exchange's bounds, [ADR-0697](../../../../../decisions/coordination/conversations/agent-organization/0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md)). Schema 21 adds this event, which records one batch, or a resume. Schemas 1 through 20 reject the type.

## Fields

All seven fields are required, and no other key is kept: the payload screen drops any other field before validation.

- `workspaceId`: the conversation, `wsp_` and 24 hex digits.
- `toAgentId`: the batch's recipient, or null for the resume of a stopped loop itself.
- `releasedCount`: the held deliveries the batch carried, an integer from 0 to 1,000; 0 for a resume.
- `countedCount`: the older messages the batch only counted, an integer from 0 to 10,000.
- `trigger`: `window` when the window slid, `owner` when the owner's turn resumed a stopped loop, `resume` when a decider resumed it.
- `oldestHeldMs`: how long the oldest released message waited, or for a resume how long the loop stood, an integer from 0 to 86,400,000.
- `occurredAt`: when the batch went out, or the loop resumed.

## Envelope

As for [`room.exchange.paused`](room-exchange-paused.md), with `schemaVersion: 21`. It carries no message text or display name.

## Failure meaning

- A writer below schema 21 skips this event and keeps every other room record.
- A batch whose text could not be read back after a restart goes as Lervo's line naming each sender instead, and is recorded the same way.
- A payload outside this closed shape is refused.
