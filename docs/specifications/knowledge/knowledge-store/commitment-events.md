# Commitment events

Status: `active`
As of: 2026-12-01

These are the six events of [ADR-0696](https://github.com/kimjh96/lervo/pull/886), at event schema 21. They ride on 21, with ADR-0693's agent memory, because they ship in the same CLI release as its readers; if a release ships schema 21 without them, they move to 22. Schemas 1 through 20 reject the types ([event envelope compatibility](../../execution/events-and-privacy/event-envelope-compatibility.md)). Below 21 the store holds no memory, so the `Stop` gate is off and records nothing.

Each event is recorded in the repository's event store with `actor.kind: system` and carries `occurredAt`. None carries message text, comment text, commitment text, or a provider session UUID: agents appear by ID, a session only as `providerSessionDigest` (the sha256 of the provider and its session ID, as room events name it), and a commitment by its ADR-0693 item ID (`memory_…`). The payload screen drops any other field before validation.

CLI 0.80.0 recorded the five `agent.commitment.*` types. Nothing records them now ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)); they stay so stored events still read.

## The Stop gate

### `agent.commitment.gated`

- **Required fields:** `agentId`, `providerSessionDigest`, `itemIds` (the actionable commitments the refusal named, 1 to 16), `refusal` (1 to 3).
- **Failure meaning:** the gate refused the `Stop`, and the agent continues. A gate that could not read the store records `agent.commitment.gate_unchecked` instead; it never passes.

### `agent.commitment.unfinished`

- **Required fields:** `agentId`, `providerSessionDigest`, `itemIds`.
- **Failure meaning:** the turn ended after 3 refusals while its agent still held work it could do.

### `agent.commitment.gate_unchecked`

- **Required fields:** `agentId`, `providerSessionDigest`, `reason`: `store_unreadable` when the store, or a memory item in it, could not be read; `gate_state_unavailable` when the gate could not read or keep its refusal count; or `launch_records_unreadable` when the hosted launch records could not be read, so no agent is known. With `launch_records_unreadable`, and only then, `agentId` is `null`: the event is the repository's, and the session appears only as its digest.
- **Failure meaning:** the turn ended unverified.

## Waking and routing

### `agent.commitment.resumed`

Recorded when an event on GitHub ended a wait.

- **Required fields:** `agentId`, `itemId`, `event`, `anchor`, `fromAgentId`, `conversationId`, and `deliveryId`. Every key is always present, with `null` where a field does not apply.

### `agent.commitment.woken`

- **Required fields:** `agentId` (the holder), `itemId`, `contentHash` (the `sha256:` hash of the item version the wake is for), `deliveryId` (the room delivery that carries it), and `occurredAt`.
- **Meaning:** a commitment Lervo captured from a turn became its holder's next turn.
- **Privacy:** identifiers, a content hash, and a time; never the commitment's subject or text.

### `room.mention.redirected`

- **Required fields:** `mentionId`, `fromWorkspaceId`, `toWorkspaceId`, `providerSessionDigest`, `itemIds` (the commitments the mention matched).
- **Failure meaning:** none recorded. When no session holds the task, no event is recorded and routing is unchanged.
