import {
  projectIdSchema,
  sha256Schema,
  timestampSchema,
  workforceAgentIdSchema,
} from "./common.js";

/**
 * Schema 19 (ADR-0687): the Lervo knowledge store and its delivery to agents. The store is the
 * fold of these events. Payloads carry identifiers, digests, counts, and enumerated reasons only:
 * never rule text, skill text, prompt text, command text, a repository path, a provider session
 * id (only its sha256), or an author name or email.
 */
export const knowledgeStoreEventTypes = [
  "knowledge.version.published",
  "knowledge.write.held",
  "knowledge.write.failed",
  "knowledge.store.conflict.recorded",
  "knowledge.store.conflict.resolved",
  "knowledge.store.merged",
  "knowledge.delivery.recorded",
  "knowledge.delivery.observed",
  "knowledge.delivery.acknowledged",
  "knowledge.action.checked",
  "knowledge.proposal.recorded",
  "knowledge.intake.turn.dropped",
  "knowledge.migration.recorded",
  "knowledge.rule.state_changed",
  "knowledge.rule.weight_changed",
  "knowledge.rule.violation_observed",
  "knowledge.notice.recorded",
] as const;

/** A store item: a kind prefix and a digest, so no item id carries a path or a name. */
const itemId = { type: "string", pattern: "^[a-z]+_[a-f0-9]{24}$" } as const;
/**
 * At most this many store items one knowledge event names in one list. A producer that chooses
 * more names only this many, so its record still satisfies the contract.
 */
export const KNOWLEDGE_EVENT_ITEM_LIMIT = 256;
/**
 * How a delivered answer carried one rule (ADR-0853): its whole text, its title, its ID named for
 * space, or only its share of a count.
 */
export const KNOWLEDGE_RULE_FORMS = ["full", "title", "id", "counted"] as const;
export type KnowledgeRuleForm = (typeof KNOWLEDGE_RULE_FORMS)[number];
/** What a call a delivery answered does; `unknown` is one Lervo could not classify (ADR-0853). */
export const KNOWLEDGE_CALL_KINDS = [
  "read",
  "write",
  "possible_write",
  "commit",
  "push",
  "merge",
  "claim",
  "pull_request",
  "review",
  "release",
  "assign",
  "unknown",
] as const;
export type KnowledgeCallKind = (typeof KNOWLEDGE_CALL_KINDS)[number];
const itemIds = {
  type: "array",
  maxItems: KNOWLEDGE_EVENT_ITEM_LIMIT,
  uniqueItems: true,
  items: itemId,
} as const;
const requestId = { type: "string", pattern: "^kwr_[a-f0-9]{24}$" } as const;
const requestIds = { type: "array", maxItems: 64, uniqueItems: true, items: requestId } as const;
const planId = { type: "string", pattern: "^kmp_[a-f0-9]{24}$" } as const;
const proposalId = { type: "string", pattern: "^kpr_[a-f0-9]{24}$" } as const;
const version = { type: "integer", minimum: 0 } as const;
const contentHash = { anyOf: [sha256Schema, { type: "null" }] } as const;
/** sha256 of the provider session id; the id itself never leaves the host. */
const sessionDigest = sha256Schema;
/** The item kinds schema 20 knows, a closed set as 0.77.0 shipped it (`knowledgeStoreBeforeV21`). */
export const knowledgeStoreItemKindsV20 = [
  "owner_rule",
  "learned_skill",
  "catalog_entry",
  "normalization_result",
  "canonicalization_result",
  "claim",
  "relation",
  "citation",
  "document_proposal",
  "lifecycle_baseline",
  // A rule's lifecycle profile (ADR-0687 rule lifecycle), from schema 20 only
  // (`knowledgeStoreBeforeV20`).
  "rule_profile",
] as const;
/**
 * The item kinds a writer of this release may publish: schema 20's and, from schema 21, an agent's
 * memory entry (ADR-0693) and the former repository path of an item convergence stored
 * (`knowledge_path`, ADR-0687). A writer checks a kind against this list before it publishes.
 */
export const knowledgeStoreWritableItemKinds = [
  ...knowledgeStoreItemKindsV20,
  "agent_memory",
  "knowledge_path",
] as const;
/**
 * From schema 21 a reader admits any kind of this shape, so a kind a later release adds folds as an
 * opaque item without a new schema or writer activation (ADR-0693). Schemas 19 and 20 keep their
 * closed sets through `knowledgeStoreBeforeV20` and `knowledgeStoreBeforeV21`.
 */
const itemKind = { type: "string", pattern: "^[a-z][a-z0-9_]{0,47}$" } as const;
/** Memory entries a delivery or an observation names (ADR-0693), from schema 21 only. */
const memoryIds = itemIds;
const occurredAt = timestampSchema;

function payload<const Id extends string, const Properties extends Record<string, unknown>>(
  id: Id,
  properties: Properties,
  optional: readonly (keyof Properties & string)[] = [],
) {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://schemas.lervo.dev/v0/${id}-event-payload.schema.json`,
    type: "object",
    properties,
    required: Object.keys(properties).filter((key) => !optional.includes(key)),
    additionalProperties: false,
  } as const;
}

export const knowledgeVersionPublishedEventPayloadSchema = payload("knowledge-version-published", {
  projectId: projectIdSchema,
  version: { type: "integer", minimum: 1 },
  manifestDigest: sha256Schema,
  baseVersion: version,
  requestId,
  writer: { enum: ["local", "hub"] },
  ruleSetDigest: sha256Schema,
  itemChanges: {
    type: "array",
    minItems: 1,
    maxItems: 256,
    items: {
      type: "object",
      additionalProperties: false,
      properties: {
        itemId,
        kind: itemKind,
        change: { enum: ["added", "changed", "removed"] },
        contentHash,
      },
      required: ["itemId", "kind", "change", "contentHash"],
    },
  },
  occurredAt,
});

export const knowledgeWriteHeldEventPayloadSchema = payload("knowledge-write-held", {
  projectId: projectIdSchema,
  requestId,
  capturedAt: timestampSchema,
  reason: { enum: ["hub_unreachable", "writer_busy", "budget_exceeded"] },
  occurredAt,
});

export const knowledgeWriteFailedEventPayloadSchema = payload("knowledge-write-failed", {
  projectId: projectIdSchema,
  requestId,
  origin: { enum: ["owner", "lervo"] },
  failureCode: {
    enum: ["base_superseded", "request_invalid", "skill_name_taken", "content_invalid"],
  },
  retryable: { type: "boolean" },
  occurredAt,
});

export const knowledgeStoreConflictRecordedEventPayloadSchema = payload(
  "knowledge-store-conflict-recorded",
  {
    projectId: projectIdSchema,
    itemId,
    publishedVersion: version,
    requestId,
    baseVersion: version,
    afterRequestIds: requestIds,
    proposedContentHash: contentHash,
    occurredAt,
  },
);

export const knowledgeStoreConflictResolvedEventPayloadSchema = payload(
  "knowledge-store-conflict-resolved",
  {
    projectId: projectIdSchema,
    itemId,
    chosenContentHash: contentHash,
    discardedContentHash: contentHash,
    version,
    occurredAt,
  },
);

export const knowledgeStoreMergedEventPayloadSchema = payload("knowledge-store-merged", {
  projectId: projectIdSchema,
  fromHistories: {
    type: "array",
    minItems: 2,
    maxItems: 8,
    uniqueItems: true,
    items: sha256Schema,
  },
  resolvedItems: itemIds,
  conflictItems: itemIds,
  occurredAt,
});

export const knowledgeDeliveryRecordedEventPayloadSchema = payload(
  "knowledge-delivery-recorded",
  {
    sessionDigest,
    /**
     * `null` for a session no Lervo agent identity names, such as the owner's own terminal; from
     * schema 20 only (`knowledgeStoreBeforeV20`).
     */
    agentId: { anyOf: [workforceAgentIdSchema, { type: "null" }] },
    /** The adapter whose hook delivered, such as `claude`, so use is measured per adapter. */
    adapter: { type: "string", pattern: "^[a-z][a-z0-9-]{0,31}$" },
    turnDigest: sha256Schema,
    version,
    /** `launch`: rules a hosted launch's system prompt carries, from schema 23 only. */
    trigger: { enum: ["session_start", "prompt", "tool_call", "gate", "recall", "launch"] },
    /** `deny` refused the call with the loaded rules as its reason; it ran after a repeat. */
    decision: { enum: ["context", "deny"] },
    selectedRuleIds: itemIds,
    loadedRuleIds: itemIds,
    omittedRules: {
      type: "array",
      maxItems: KNOWLEDGE_EVENT_ITEM_LIMIT,
      items: {
        type: "object",
        additionalProperties: false,
        properties: { itemId, reason: { enum: ["character_limit", "not_applicable"] } },
        required: ["itemId", "reason"],
      },
    },
    outputCharacters: { type: "integer", minimum: 0 },
    /**
     * From schema 21 (ADR-0693): the agent memory entries the delivery chose, those it gave the
     * session, each as its subject line or its text with its anchors' state, and those it left out.
     * `recall` is a delivery an agent asked for; `against_canon` is an entry an owner rule or an
     * accepted decision overrides.
     */
    selectedMemoryIds: memoryIds,
    loadedMemory: {
      type: "array",
      maxItems: KNOWLEDGE_EVENT_ITEM_LIMIT,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          itemId,
          form: { enum: ["subject", "text"] },
          anchors: { enum: ["none", "current", "stale", "unknown"] },
        },
        required: ["itemId", "form", "anchors"],
      },
    },
    omittedMemory: {
      type: "array",
      maxItems: KNOWLEDGE_EVENT_ITEM_LIMIT,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          itemId,
          reason: { enum: ["character_limit", "not_applicable", "against_canon"] },
        },
        required: ["itemId", "reason"],
      },
    },
    /**
     * From schema 24 (ADR-0726, agent memory performance): the characters of memory text this
     * delivery gave, on a delivery that carries memory. A count only, never the text.
     */
    memoryCharacters: { type: "integer", minimum: 0 },
    /**
     * From schema 24: the wall and CPU time, in microseconds, a tool hook spent reading and
     * selecting memory for all of its calls, on the first delivery it records after they choose (one it
     * records before reading memory carries none); a
     * reader sums one hook's deliveries. CPU counts every thread of the hook process
     * (`process.cpuUsage`), so it can exceed wall time; a Git child's is in wall time only.
     */
    memorySelection: {
      type: "object",
      additionalProperties: false,
      properties: {
        wallMicroseconds: { type: "integer", minimum: 0 },
        cpuMicroseconds: { type: "integer", minimum: 0 },
      },
      required: ["wallMicroseconds", "cpuMicroseconds"],
    },
    /**
     * From schema 31 (ADR-0853): every rule the answer carried, the rules for every reply included,
     * with the form the model got: its whole text, its title, its ID named for space, or only its
     * share of a count. A record without the list says nothing of forms: they are unknown.
     */
    ruleForms: {
      type: "array",
      maxItems: KNOWLEDGE_EVENT_ITEM_LIMIT,
      items: {
        type: "object",
        additionalProperties: false,
        properties: { ruleId: itemId, form: { enum: KNOWLEDGE_RULE_FORMS } },
        required: ["ruleId", "form"],
      },
    },
    /**
     * From schema 31: what the calls this answer was for do, each kind once, in the order the tool
     * call's statements first show it: a read, a write, a write the call may make (ADR-0860), an
     * action (ADR-0729), or `unknown` for one Lervo could not classify.
     */
    callKinds: {
      type: "array",
      maxItems: KNOWLEDGE_EVENT_ITEM_LIMIT,
      items: { enum: KNOWLEDGE_CALL_KINDS },
    },
    /**
     * From schema 31: when the session's context was last emptied before this delivery, as far as
     * Lervo knows. A delivery made earlier than it is no longer in the context, unless a launch's
     * system prompt carries it. Absent when no emptying is known.
     */
    contextStartedAt: occurredAt,
    /**
     * From schema 34 (ADR-1021): whose context of the session the answer went to: the digest of the
     * subagent's ID, or `null` for the session's own. Absent when that is not known, as for a
     * command, whose environment names the session alone.
     */
    subagentDigest: { anyOf: [sha256Schema, { type: "null" }] },
    occurredAt,
  },
  // Schema 20 requires both and schema 19, as 0.76.0 shipped it, has neither
  // (`knowledgeStoreBeforeV20`, `knowledgeStoreFromV20`). The memory fields are schema 21's
  // (`knowledgeStoreBeforeV21`), and the memory measures 24's (`knowledgeStoreBeforeV24`).
  // The rule forms, call kinds, and context start are schema 31's (`knowledgeStoreBeforeV31`), and
  // the subagent 34's (`knowledgeStoreBeforeV34`).
  [
    "adapter",
    "decision",
    "selectedMemoryIds",
    "loadedMemory",
    "omittedMemory",
    "memoryCharacters",
    "memorySelection",
    "ruleForms",
    "callKinds",
    "contextStartedAt",
    "subagentDigest",
  ],
);

export const knowledgeDeliveryObservedEventPayloadSchema = payload(
  "knowledge-delivery-observed",
  {
    sessionDigest,
    turnDigest: sha256Schema,
    version,
    observedRuleIds: itemIds,
    unknownRuleIds: itemIds,
    /** From schema 21: loaded memory entries the transcript shows, or does not (ADR-0693). */
    observedMemoryIds: memoryIds,
    unknownMemoryIds: memoryIds,
    evidence: { enum: ["provider_transcript_match"] },
    occurredAt,
  },
  ["observedMemoryIds", "unknownMemoryIds"],
);

export const knowledgeDeliveryAcknowledgedEventPayloadSchema = payload(
  "knowledge-delivery-acknowledged",
  {
    sessionDigest,
    agentId: workforceAgentIdSchema,
    version,
    ruleSetDigest: sha256Schema,
    appliedRuleIds: itemIds,
    /** From schema 21: the memory entries the agent says it applied (ADR-0693). */
    appliedMemoryIds: memoryIds,
    occurredAt,
  },
  ["appliedMemoryIds"],
);

export const knowledgeActionCheckedEventPayloadSchema = {
  ...actionCheckedPayload(),
  // ADR-0855: only a check that did not decide in time names a cause, and only one that
  // missed its deadline records what it decided afterwards.
  allOf: [
    {
      if: { properties: { outcome: { enum: ["allowed", "held"] } }, required: ["outcome"] },
      then: { properties: { failedOpenCause: false, lateOutcome: false } },
    },
    {
      if: { properties: { lateOutcome: { type: "string" } }, required: ["lateOutcome"] },
      then: {
        properties: { failedOpenCause: { const: "deadline" } },
        required: ["failedOpenCause"],
      },
    },
  ],
} as const;

function actionCheckedPayload() {
  return payload(
    "knowledge-action-checked",
    {
      actor: { enum: ["agent", "unmanaged"] },
      sessionDigest,
      checkoutDigest: sha256Schema,
      action: { enum: ["commit", "push", "merge", "claim"] },
      enforcementPoint: { enum: ["provider_hook", "git_hook", "lervo_cli"] },
      acknowledgedRuleSetDigest: { anyOf: [sha256Schema, { type: "null" }] },
      currentRuleSetDigest: { anyOf: [sha256Schema, { type: "null" }] },
      outcome: { enum: ["allowed", "held", "failed_open"] },
      versionVerification: { enum: ["verified", "unverified"] },
      // The next three are schema 29's (`knowledgeStoreBeforeV29`, ADR-0855).
      failedOpenCause: {
        enum: ["deadline", "lervo_missing", "gate_failed", "check_failed", "session_unreadable"],
      },
      lateOutcome: { enum: ["allowed", "held"] },
      checkId: { type: "string", pattern: "^[A-Za-z0-9._-]{1,64}$" },
      occurredAt,
    },
    ["sessionDigest", "failedOpenCause", "lateOutcome", "checkId"],
  );
}

/**
 * How a proposal ended that no commit applied and no session declined (ADR-1181, schema 35):
 * the base branch holds what it asked for, its change went on in a proposal for the newer bytes,
 * it conflicts with them, the store view returned the document to its base, a session had declined
 * the same bytes, or the split it belonged to was undone.
 */
export const documentProposalEndReasons = [
  "already_held",
  "carried",
  "conflicts",
  "returned",
  "declined_before",
  "split_undone",
] as const;
export type DocumentProposalEndReason = (typeof documentProposalEndReasons)[number];

export const knowledgeProposalRecordedEventPayloadSchema = payload(
  "knowledge-proposal-recorded",
  {
    projectId: projectIdSchema,
    proposalId,
    documentPathDigest: sha256Schema,
    // `canonicalization` is schema 21's (`knowledgeStoreBeforeV21`).
    kind: { enum: ["freshness", "normalization", "canonicalization"] },
    // `ended`, its reasons, and the three fields after them are schema 35's (`knowledgeStoreBeforeV35`).
    state: { enum: ["stored", "offered", "applied", "declined", "aged", "ended"] },
    sessionDigest,
    commitSha: { type: "string", pattern: "^[a-f0-9]{40}$" },
    reasonCode: {
      enum: ["out_of_scope", "incorrect", "superseded", ...documentProposalEndReasons],
    },
    baseHash: { anyOf: [sha256Schema, { type: "null" }] },
    contentHash: { anyOf: [sha256Schema, { type: "null" }] },
    nextProposalId: proposalId,
    occurredAt,
  },
  ["sessionDigest", "commitSha", "reasonCode", "baseHash", "contentHash", "nextProposalId"],
);

export const knowledgeIntakeTurnDroppedEventPayloadSchema = payload(
  "knowledge-intake-turn-dropped",
  {
    projectId: projectIdSchema,
    turnDigest: sha256Schema,
    reason: { enum: ["queue_full", "budget_exceeded", "expired"] },
    queueDepth: { type: "integer", minimum: 0 },
    occurredAt,
  },
);

export const knowledgeMigrationRecordedEventPayloadSchema = payload(
  "knowledge-migration-recorded",
  {
    projectId: projectIdSchema,
    repositoryId: projectIdSchema,
    planId,
    phase: { enum: ["planned", "applied", "verified", "restored"] },
    itemCount: { type: "integer", minimum: 0 },
    planDigest: sha256Schema,
    storeVersion: version,
    restoredFromVersion: version,
    checks: {
      type: "array",
      maxItems: 16,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          checkId: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
          result: { enum: ["passed", "failed"] },
        },
        required: ["checkId", "result"],
      },
    },
    occurredAt,
  },
  ["restoredFromVersion", "checks"],
);

/** The rule lifecycle (ADR-0687, rule-lifecycle.md): states, weights, and observed violations. */
const ruleId = { type: "string", pattern: "^rule_[a-f0-9]{24}$" } as const;
const ruleState = { enum: ["active", "dormant", "superseded", "retired"] } as const;
const ruleWeight = { enum: ["required", "normal", "reference"] } as const;
const eventId = { type: "string", pattern: "^evt_[A-Za-z0-9_]{1,64}$" } as const;
/**
 * One piece of a transition's evidence: an event ID, the version of the conflict check that ran,
 * or the sha256 digest of a sentence the check matched. Never the sentence itself.
 */
const evidenceRef = { anyOf: [eventId, version, sha256Schema] } as const;

/** A change Lervo made on its own must name its evidence (ADR-0687, rule-lifecycle.md). */
function lervoNeedsEvidence<const Schema extends Record<string, unknown>>(schema: Schema) {
  return {
    ...schema,
    if: { properties: { by: { const: "lervo" } }, required: ["by"] },
    then: { properties: { evidenceRefs: { type: "array", minItems: 1 } } },
  } as const;
}

export const knowledgeRuleStateChangedEventPayloadSchema = lervoNeedsEvidence(
  payload("knowledge-rule-state-changed", {
    projectId: projectIdSchema,
    ruleId,
    version,
    fromState: { anyOf: [ruleState, { type: "null" }] },
    toState: ruleState,
    by: { enum: ["owner", "lervo"] },
    reason: {
      enum: [
        "stated",
        "used_again",
        "unused",
        "scope_unmatched",
        "imported",
        "newer_statement",
        "conflict_check",
        "merged",
        "owner_said",
        "scope_gone",
        "ended",
        "restored",
      ],
    },
    supersededBy: { anyOf: [ruleId, { type: "null" }] },
    // Event IDs, or the version of the conflict check that matched the rule.
    evidenceRefs: { type: "array", maxItems: 16, items: evidenceRef },
    occurredAt,
  }),
);

export const knowledgeRuleWeightChangedEventPayloadSchema = lervoNeedsEvidence(
  payload("knowledge-rule-weight-changed", {
    projectId: projectIdSchema,
    ruleId,
    version,
    fromWeight: ruleWeight,
    toWeight: ruleWeight,
    by: { enum: ["owner", "lervo"] },
    reason: { enum: ["stated", "violations", "violations_stopped", "unused"] },
    // The violation events, or the owner statement's event.
    evidenceRefs: { type: "array", maxItems: 16, items: evidenceRef },
    occurredAt,
  }),
);

export const knowledgeRuleViolationObservedEventPayloadSchema = payload(
  "knowledge-rule-violation-observed",
  {
    projectId: projectIdSchema,
    ruleId,
    source: { enum: ["check_failed", "review_finding", "owner_restated"] },
    // A check result or review finding ID, or the owner turn's digest; never its text.
    evidenceRef: {
      anyOf: [sha256Schema, { type: "string", pattern: "^[a-z]+_[A-Za-z0-9]{1,64}$" }],
    },
    occurredAt,
  },
);

/** Whether the owner saw a lifecycle notice line, and where; `unseen` is recorded, not silent. */
export const knowledgeNoticeRecordedEventPayloadSchema = {
  ...payload("knowledge-notice-recorded", {
    projectId: projectIdSchema,
    noticeId: { type: "string", pattern: "^kno_[a-f0-9]{24}$" },
    eventRefs: { type: "array", minItems: 1, maxItems: 16, uniqueItems: true, items: eventId },
    channel: { enum: ["learned_notice", "ade_notice", "lead_delivery", "none"] },
    state: { enum: ["shown", "unseen"] },
    occurredAt,
  }),
  // A line no channel carried was not shown.
  if: { properties: { channel: { const: "none" } }, required: ["channel"] },
  then: { properties: { state: { const: "unseen" } } },
} as const;
