/** ADR-0700: every work record payload field. A title and a `doneWhen` are short paraphrases. */
export const workRecordPayloadAllowlists = {
  "plan.work.changed": ["record", "cause", "by", "occurredAt", "message"],
  "plan.work.called": ["itemId", "revision", "providerSessionDigest", "occurredAt"],
  "plan.work.undelivered": ["itemId", "revision", "code", "occurredAt"],
  "plan.work.held": ["agentId", "workspaceId", "reason", "until", "occurredAt", "unordered"],
  "plan.work.adopted": ["read", "written", "sources", "occurredAt"],
} as const;
export const workRecordPayloadSchemas = {
  "plan.work.changed": "planWorkChangedEventPayload",
  "plan.work.called": "planWorkCalledEventPayload",
  "plan.work.undelivered": "planWorkUndeliveredEventPayload",
  "plan.work.held": "planWorkHeldEventPayload",
  "plan.work.adopted": "planWorkAdoptedEventPayload",
} as const;
