/** ADR-0700: every work record payload field. A title and a `doneWhen` are short paraphrases. */
export const workRecordPayloadAllowlists = {
  "plan.work.changed": ["record", "cause", "occurredAt"],
  "plan.work.called": ["itemId", "revision", "providerSessionDigest", "occurredAt"],
  "plan.work.held": ["agentId", "workspaceId", "reason", "until", "occurredAt"],
  "plan.work.adopted": ["read", "written", "sources", "occurredAt"],
} as const;
export const workRecordPayloadSchemas = {
  "plan.work.changed": "planWorkChangedEventPayload",
  "plan.work.called": "planWorkCalledEventPayload",
  "plan.work.held": "planWorkHeldEventPayload",
  "plan.work.adopted": "planWorkAdoptedEventPayload",
} as const;
