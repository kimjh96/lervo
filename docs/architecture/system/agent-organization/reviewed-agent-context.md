# Reviewed agent context

Agent context is keyed by agent ID and assembled from exact identity, work, conversation, and reviewed-expertise sources. Provider-native memory and generated summaries are projections, not authority. Agents remain continuous across Codex, Claude, and future providers; hidden model state is not durable knowledge.

`agent.context.promoted` records an exact source, CAS summary, review event, memory kind, stable subject, agent-only audience, sensitivity, confidence, opaque retrieval digests, observation and expiry coordinates, and optional supersession. Review must attest the exact summary hash: a generic successful review cannot authorize unrelated bytes. Only one active subject is allowed per agent and layer.

Verified managed repository-work results become medium-confidence, ninety-day work-outcome memory for their exact worker. Preferences, relationships, decisions, and durable expertise still require explicit reviewed promotion. Shared repository facts belong in canonical repository knowledge, not personal context.

Node selects at most eight unexpired internal entries whose opaque retrieval digests match the current request. Restricted and unrelated entries remain locally inspectable but are excluded from provider injection. `agent.context.handoff.recorded` transfers only listed entries to an active successor.

`@lervo/agent-organization` validates and projects these events; the CLI coordinates explicit mutations. Node materializes a bounded, rebuildable document and injects it as required governance context. The materializer owns only deterministic bounded memory retrieval and rendering. It neither chooses provider behavior nor treats selection as evidence of provider use.

## Qualifying reviews

Only these reviews qualify, and each one qualifies only when its own candidate or result hash equals the summary hash:

- an approved knowledge candidate or reconciliation;
- a verified knowledge item;
- a passed verification result;
- a verified `conversation.repository_work.completed` event, which must also name the same worker agent.

## Work-outcome memory

Work-outcome memory uses the repository-work completion as both its source and its review. Lervo copies the exact published result bytes into repository CAS and records only hashes of bounded retrieval terms. Event payloads contain neither the result text nor the search terms. Retries use deterministic event and entry identities, so a retry produces the same promotion rather than a second one.

## Supersession and fail-closed checks

A changed understanding must explicitly supersede the active entry for the same agent, layer, and subject. An invalid time order, missing or mismatched evidence, or an unacknowledged contradiction fails closed. A disagreement in review or hash, agent, time, subject, or CAS rejects promotion or materialization.

## Failure and privacy meaning

- Expiry and relevance filtering leave memory out of a request. They do not delete it or claim it is false.
- Restricted, expired, superseded, and unrelated entries remain inspectable, but Node does not send them to a provider.
- Agent-context event payloads exclude raw messages, results, retrieval terms, credentials, provider state, and hidden reasoning.
- Selection, document loading, injection, and provider use are separate evidence claims. Rendering does not prove provider use.

## Participation reason codes

In conversation participation, a non-owner records `turn_not_owned`. An owner that finds no useful contribution records `not_relevant`. [ADR-0454](../../../decisions/coordination/conversations/agent-organization/0454-open-multi-responder-rooms-and-natural-staffing.md) adds `relevance_declined` and `secondary_window_closed` for fan-out responders.
