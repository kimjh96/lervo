/**
 * ADR-0696 (schema 21): the `Stop` gate's records, event resume, and a redirected mention keep
 * identifiers, enumerated names, and times only, never message, comment, or commitment text, and
 * a session only as its digest.
 */
export const agentCommitmentPayloadAllowlists = {
  "agent.commitment.gated": [
    "agentId",
    "providerSessionDigest",
    "itemIds",
    "refusal",
    "occurredAt",
  ],
  "agent.commitment.unfinished": ["agentId", "providerSessionDigest", "itemIds", "occurredAt"],
  "agent.commitment.gate_unchecked": ["agentId", "providerSessionDigest", "reason", "occurredAt"],
  "agent.commitment.resumed": [
    "agentId",
    "itemId",
    "event",
    "anchor",
    "fromAgentId",
    "conversationId",
    "deliveryId",
    "occurredAt",
  ],
  "agent.commitment.woken": ["agentId", "itemId", "contentHash", "deliveryId", "occurredAt"],
  "agent.commitment.wake_delivered": [
    "agentId",
    "itemId",
    "contentHash",
    "deliveryId",
    "occurredAt",
  ],
  "room.mention.redirected": [
    "mentionId",
    "fromWorkspaceId",
    "toWorkspaceId",
    "providerSessionDigest",
    "itemIds",
    "occurredAt",
  ],
} as const;
export const agentCommitmentPayloadSchemas = {
  "agent.commitment.gated": "agentCommitmentGatedEventPayload",
  "agent.commitment.unfinished": "agentCommitmentUnfinishedEventPayload",
  "agent.commitment.gate_unchecked": "agentCommitmentGateUncheckedEventPayload",
  "agent.commitment.resumed": "agentCommitmentResumedEventPayload",
  "agent.commitment.woken": "agentCommitmentWokenEventPayload",
  "agent.commitment.wake_delivered": "agentCommitmentWakeDeliveredEventPayload",
  "room.mention.redirected": "roomMentionRedirectedEventPayload",
} as const;
