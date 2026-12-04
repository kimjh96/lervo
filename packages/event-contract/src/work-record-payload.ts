/** ADR-0700: every work record payload field. A title and a `doneWhen` are short paraphrases. */
export const workRecordPayloadAllowlists = {
  "plan.work.changed": ["record", "cause", "by", "occurredAt", "message"],
  "plan.work.called": ["itemId", "revision", "providerSessionDigest", "occurredAt"],
  "plan.work.undelivered": ["itemId", "revision", "code", "stage", "cause", "occurredAt"],
  "plan.work.held": ["agentId", "workspaceId", "reason", "until", "occurredAt", "unordered"],
  "plan.work.adopted": ["read", "written", "sources", "occurredAt"],
  "plan.work.unbacked": [
    "agentId",
    "workspaceId",
    "named",
    "itemId",
    "providerSessionDigest",
    "occurredAt",
  ],
  "plan.work.backed": [
    "agentId",
    "workspaceId",
    "backed",
    "itemId",
    "providerSessionDigest",
    "occurredAt",
  ],
  "plan.work.waiting": [
    "itemId",
    "agentId",
    "workspaceId",
    "since",
    "until",
    "ended",
    "revision",
    "occurredAt",
  ],
} as const;
export const workRecordPayloadSchemas = {
  "plan.work.changed": "planWorkChangedEventPayload",
  "plan.work.called": "planWorkCalledEventPayload",
  "plan.work.undelivered": "planWorkUndeliveredEventPayload",
  "plan.work.held": "planWorkHeldEventPayload",
  "plan.work.adopted": "planWorkAdoptedEventPayload",
  "plan.work.unbacked": "planWorkUnbackedEventPayload",
  "plan.work.backed": "planWorkBackedEventPayload",
  "plan.work.waiting": "planWorkWaitingEventPayload",
} as const;
