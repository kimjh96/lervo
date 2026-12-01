# Commitment events

Status: `active`
As of: 2026-12-01

These are the five events of [ADR-0696](https://github.com/kimjh96/lervo/pull/886), at event schema 21. They ride on 21, with ADR-0693's agent memory, because they ship in the same CLI release as its readers; if a release ships schema 21 without them, they move to 22. Schemas 1 through 20 reject the types ([event envelope compatibility](../../execution/events-and-privacy/event-envelope-compatibility.md)). Below 21 the store holds no memory, so the `Stop` gate is off and records nothing.

Each event is recorded in the repository's event store with `actor.kind: system` and carries `occurredAt`. None carries message text, comment text, commitment text, or a provider session UUID: agents appear by ID, a session only as `providerSessionDigest` (the sha256 of the provider and its session ID, as room events name it), and a commitment by its ADR-0693 item ID (`memory_…`). The payload screen drops any other field before validation.

## The Stop gate

These three are recorded by the gate ([agent commitments and the Stop gate](agent-commitments.md)), only after its anchor check.

### `agent.commitment.gated`

- **Required fields:** `agentId`, `providerSessionDigest`, `itemIds` (the actionable commitments the refusal named, 1 to 16), `refusal` (1 to 3).
- **Failure meaning:** the gate refused the `Stop`, and the agent continues. A gate that could not read the store records `agent.commitment.gate_unchecked` instead; it never passes.

### `agent.commitment.unfinished`

- **Required fields:** `agentId`, `providerSessionDigest`, `itemIds`.
- **Failure meaning:** the turn ended after 3 refusals while its agent still held work it could do. The lead sees a room line; delivery to the product owner is plan item `pli_ef9715d9fec1de535c9ea55b`.

### `agent.commitment.gate_unchecked`

- **Required fields:** `agentId`, `providerSessionDigest`, `reason`: `store_unreadable` when the store, or a memory item in it, could not be read; `gate_state_unavailable` when the gate could not read or keep its refusal count; or `launch_records_unreadable` when the hosted launch records could not be read, so no agent is known. With `launch_records_unreadable`, and only then, `agentId` is `null`: the event is the repository's, and the session appears only as its digest.
- **Failure meaning:** the turn ended unverified, never as a pass. With an agent, the lead is notified with a room line. With `launch_records_unreadable`, no lead is known, so the operating attention report shows a `commitment_gate_unchecked` item to the owner and in the agents' health lines, and the turn's `systemMessage` tells the agent.

## Event resume and routing

Event resume and one session per task (ADR-0696 parts 2 and 3) record these two. Their payloads are defined here so the gate and their writers read one shape.

### `agent.commitment.resumed`

- **Required fields:** `agentId`, `itemId`, `event` (one of the six wait events), `anchor` (a pull request or a tag in the anchor check's shape, or `null` for `room_answered`), `fromAgentId` and `conversationId` (for `room_answered`; `null` otherwise), and `deliveryId`. Every key is always present, with `null` where a field does not apply.
- **Failure meaning:** the session that held the commitment is gone, and the delivery goes to the agent's session that worked last, as any turn does. This record ends a `room_answered` or a `review_commented` wait when its `itemId` and `event` match the wait and it is newer than the wait's `since`; for `room_answered`, its `fromAgentId` must be the awaited agent. Event resume writes it for a review only after the wait function decided the wait ended, so it keeps that outcome after the forge observation file drops the review. It never ends a state wait: `ci_completed` is decided from the CI summary on the pull request's state in the anchor check (`anchorStates`), and `review_commented` otherwise from the observed reviews and comments, through the walk of the commitment's holders ([agent commitments and the Stop gate](agent-commitments.md#the-stop-gate)).

### `room.mention.redirected`

- **Required fields:** `mentionId`, `fromWorkspaceId`, `toWorkspaceId`, `providerSessionDigest`, `itemIds` (the commitments the mention matched).
- **Failure meaning:** none recorded. When no session holds the task, no event is recorded and routing is unchanged.
