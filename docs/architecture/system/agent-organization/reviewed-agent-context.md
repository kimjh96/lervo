# Reviewed agent context

Agent context is keyed by agent ID and assembled from exact identity, work, conversation, and reviewed-expertise sources. Provider-native memory and generated summaries are projections, not authority. Agents remain continuous across Codex, Claude, and future providers; hidden model state is not durable knowledge.

## Promotion contract

`agent.context.promoted` records:

- an exact source, CAS summary, and review event;
- memory kind, stable subject, agent-only audience, sensitivity, and confidence;
- opaque retrieval digests;
- observation and expiry coordinates;
- optional supersession.

Except for conversation notes (see [Conversation notes](#conversation-notes)), review must attest the exact summary hash: a generic successful review cannot authorize unrelated bytes. Each agent, layer, and subject combination may have only one active entry.

## Memory sources

- Verified managed repository-work results become medium-confidence, ninety-day work-outcome memory for their exact worker.
- Under [ADR-0454](../../../decisions/coordination/conversations/agent-organization/0454-open-multi-responder-rooms-and-natural-staffing.md), an agent that published in a turn may also record a self-reported `conversation_note`, and concluded discussions write `decision_rationale` memory for every participant.
- Under [ADR-0460](../../../decisions/coordination/deliberation/0460-trigger-tiered-deliberation-at-decision-points.md), a converged Tier 1 or Tier 2 deliberation writes `decision_rationale` memory for every participant agent and the proxy.
- Other preferences, relationships, decisions, and durable expertise still require explicit reviewed promotion.
- Shared repository facts belong in canonical repository knowledge, not personal context.

## Selection and handoff

Node selects at most eight unexpired internal entries whose opaque retrieval digests match the current request. Restricted and unrelated entries remain locally inspectable but are excluded from provider injection. Conversation notes never enter the materialized agent context.

`agent.context.handoff.recorded` transfers only listed entries to an active successor; a handoff that includes a conversation note is refused.

## Component ownership

- `@lervo/agent-organization` validates and projects these events.
- The CLI coordinates explicit mutations.
- Node materializes a bounded, rebuildable document and injects it as required governance context.
- The materializer owns only deterministic bounded memory retrieval and rendering. It neither chooses provider behavior nor treats selection as evidence of provider use.

## Qualifying reviews

For every memory kind except `conversation_note`, only these reviews qualify, and each one qualifies only when its own candidate or result hash equals the summary hash:

- an approved knowledge candidate or reconciliation;
- a verified knowledge item;
- a passed verification result;
- a verified `conversation.repository_work.completed` event, which must also name the same worker agent.

## Conversation notes

[ADR-0648](../../../decisions/coordination/conversations/agent-organization/0648-attest-a-conversation-note-by-its-delivery-receipt.md) attests a `conversation_note` by provenance, not by a review of its content:

- The note's source and its review are both the delivery's `room.mention.delivered` receipt. That receipt must resolve to a `room.mention.recorded` addressed to the note's agent by another agent, never the owner and never the agent itself. The mention record must come before the receipt, and the receipt before the promotion.
- The projection refuses a second note on the same receipt, even after the first is superseded.
- A note is in the `work` layer, at medium confidence, and internal. It expires within 30 days of its observation, and its summary is at most 2,048 bytes.
- A note may supersede only another note, never reviewed memory.
- Only `memoryKind: conversation_note` takes this path. Every other kind still needs a review that binds its exact summary.
- Writers project the agent's context with the note and append it only when the projection accepts it.

[ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md) amends this: a note is now attested by the agent's own result of the work its turn was for. A note from before work records stays attested by its delivery ([Lervo ADE rooms](../../../specifications/execution/product-surfaces/ade-rooms.md)). ADR-0693 is still proposed in part and would replace per-turn notes with merged memory entries.

## Work-outcome memory

Work-outcome memory uses the repository-work completion as both its source and its review. Lervo copies the exact published result bytes into repository CAS and records only hashes of bounded retrieval terms. Event payloads contain neither the result text nor the search terms. Retries use deterministic event and entry identities, so a retry produces the same promotion rather than a second one.

## Supersession and fail-closed checks

- A changed understanding must explicitly supersede the active entry for the same agent, layer, and subject.
- An invalid time order, missing or mismatched evidence, or an unacknowledged contradiction fails closed.
- A disagreement in review or hash, agent, time, subject, or CAS rejects promotion or materialization.

## Failure and privacy meaning

- Expiry and relevance filtering leave memory out of a request. They do not delete it or claim it is false.
- Restricted, expired, superseded, and unrelated entries remain inspectable, but Node does not send them to a provider.
- Agent-context event payloads exclude raw messages, results, retrieval terms, credentials, provider state, and hidden reasoning.
- Selection, document loading, injection, and provider use are separate evidence claims. Rendering does not prove provider use.

## Participation reason codes

In conversation participation:

- A non-owner records `turn_not_owned`.
- An owner that finds no useful contribution records `not_relevant`.
- [ADR-0454](../../../decisions/coordination/conversations/agent-organization/0454-open-multi-responder-rooms-and-natural-staffing.md) adds `relevance_declined` and `secondary_window_closed` for fan-out responders.
