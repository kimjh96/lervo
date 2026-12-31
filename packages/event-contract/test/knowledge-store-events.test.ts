import { describe, expect, it } from "vitest";
import {
  agentCommitmentEventTypes,
  eventTypesV17,
  eventTypesV18,
  eventTypesV20,
  eventTypesV21,
  knowledgeStoreEventTypes,
  roomExchangeHoldEventTypes,
  validateSchema,
  type EventType,
} from "@lervo/schemas";
import {
  agentMemoryEventSchemaVersion,
  knowledgeStoreEventSchemaVersion,
  knowledgeStoreWriteEventSchemaVersion,
} from "../src/event-schema-versions.js";
import { sanitizeEventPayload } from "../src/redaction.js";

const projectId = "prj_knowledge_store1";
const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
const ruleId = `rule_${"a".repeat(24)}`;
const requestId = `kwr_${"b".repeat(24)}`;
const agentId = `agt_${"c".repeat(24)}`;
const occurredAt = "2026-11-30T08:00:00.000Z";

const payloads = {
  "knowledge.version.published": {
    projectId,
    version: 1,
    manifestDigest: digest("1"),
    baseVersion: 0,
    requestId,
    writer: "local",
    ruleSetDigest: digest("2"),
    itemChanges: [
      { itemId: ruleId, kind: "owner_rule", change: "added", contentHash: digest("3") },
    ],
    occurredAt,
  },
  "knowledge.write.held": {
    projectId,
    requestId,
    capturedAt: occurredAt,
    reason: "hub_unreachable",
    occurredAt,
  },
  "knowledge.write.failed": {
    projectId,
    requestId,
    origin: "lervo",
    failureCode: "base_superseded",
    retryable: true,
    occurredAt,
  },
  "knowledge.store.conflict.recorded": {
    projectId,
    itemId: ruleId,
    publishedVersion: 2,
    requestId,
    baseVersion: 1,
    afterRequestIds: [],
    proposedContentHash: null,
    occurredAt,
  },
  "knowledge.store.conflict.resolved": {
    projectId,
    itemId: ruleId,
    chosenContentHash: digest("4"),
    discardedContentHash: null,
    version: 3,
    occurredAt,
  },
  "knowledge.store.merged": {
    projectId,
    fromHistories: [digest("5"), digest("6")],
    resolvedItems: [],
    conflictItems: [ruleId],
    occurredAt,
  },
  "knowledge.delivery.recorded": {
    sessionDigest: digest("7"),
    agentId,
    turnDigest: digest("8"),
    version: 3,
    adapter: "claude",
    trigger: "session_start",
    decision: "context",
    selectedRuleIds: [ruleId],
    loadedRuleIds: [ruleId],
    omittedRules: [{ itemId: `rule_${"d".repeat(24)}`, reason: "character_limit" }],
    outputCharacters: 8_412,
    occurredAt,
  },
  "knowledge.delivery.observed": {
    sessionDigest: digest("7"),
    turnDigest: digest("8"),
    version: 3,
    observedRuleIds: [ruleId],
    unknownRuleIds: [],
    evidence: "provider_transcript_match",
    occurredAt,
  },
  "knowledge.delivery.acknowledged": {
    sessionDigest: digest("7"),
    agentId,
    version: 3,
    ruleSetDigest: digest("2"),
    appliedRuleIds: [ruleId],
    occurredAt,
  },
  "knowledge.action.checked": {
    actor: "unmanaged",
    checkoutDigest: digest("9"),
    action: "commit",
    enforcementPoint: "git_hook",
    acknowledgedRuleSetDigest: null,
    currentRuleSetDigest: digest("2"),
    outcome: "allowed",
    versionVerification: "verified",
    occurredAt,
  },
  "knowledge.proposal.recorded": {
    projectId,
    proposalId: `kpr_${"e".repeat(24)}`,
    documentPathDigest: digest("a"),
    kind: "freshness",
    state: "declined",
    sessionDigest: digest("7"),
    reasonCode: "out_of_scope",
    occurredAt,
  },
  "knowledge.intake.turn.dropped": {
    projectId,
    turnDigest: digest("b"),
    reason: "queue_full",
    queueDepth: 32,
    occurredAt,
  },
  "knowledge.migration.recorded": {
    projectId,
    repositoryId: projectId,
    planId: `kmp_${"f".repeat(24)}`,
    phase: "verified",
    itemCount: 1_522,
    planDigest: digest("c"),
    storeVersion: 1,
    checks: [{ checkId: "regression_list", result: "passed" }],
    occurredAt,
  },
  "knowledge.rule.state_changed": {
    projectId,
    ruleId: `rule_${"a".repeat(24)}`,
    version: 4,
    fromState: "active",
    toState: "superseded",
    by: "lervo",
    reason: "merged",
    supersededBy: `rule_${"b".repeat(24)}`,
    evidenceRefs: ["evt_knowledgemerge01", 3, digest("9")],
    occurredAt,
  },
  "knowledge.rule.weight_changed": {
    projectId,
    ruleId: `rule_${"a".repeat(24)}`,
    version: 5,
    fromWeight: "normal",
    toWeight: "required",
    by: "lervo",
    reason: "violations",
    evidenceRefs: ["evt_violation01", "evt_violation02", "evt_violation03"],
    occurredAt,
  },
  "knowledge.rule.violation_observed": {
    projectId,
    ruleId: `rule_${"a".repeat(24)}`,
    source: "owner_restated",
    evidenceRef: digest("d"),
    occurredAt,
  },
  "knowledge.notice.recorded": {
    projectId,
    noticeId: `kno_${"e".repeat(24)}`,
    eventRefs: ["evt_knowledgemerge01"],
    channel: "none",
    state: "unseen",
    occurredAt,
  },
} as const satisfies Record<(typeof knowledgeStoreEventTypes)[number], Record<string, unknown>>;
type KnowledgeStoreEventType = keyof typeof payloads;
const types = Object.keys(payloads) as KnowledgeStoreEventType[];

function versionWith(kind: string) {
  return {
    ...payloads["knowledge.version.published"],
    itemChanges: [
      { itemId: `memory_${"f".repeat(24)}`, kind, change: "added", contentHash: digest("9") },
    ],
  };
}

function envelope(type: EventType, schemaVersion: number, payload: Record<string, unknown>) {
  return {
    eventId: "evt_knowledgestore01",
    projectId,
    runId: "run_knowledge_store1",
    sessionId: "ses_knowledge_store1",
    seq: 1,
    type,
    occurredAt,
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: digest("0"),
    payload,
    previousHash: null,
    eventHash: digest("0"),
  };
}

describe("the knowledge store (schemas 19 through 21, ADR-0687, ADR-0693)", () => {
  it("covers every event type from schema 19, and writes a delivery as recorded from 20", () => {
    expect(knowledgeStoreEventSchemaVersion).toBe(19);
    expect(types.sort()).toEqual([...knowledgeStoreEventTypes].sort());
    for (const type of types)
      for (let schemaVersion = 1; schemaVersion <= 21; schemaVersion++)
        expect(
          validateSchema("event", envelope(type, schemaVersion, payloads[type])).valid,
          `${type} ${schemaVersion}`,
        ).toBe(
          schemaVersion >= 20 || (schemaVersion === 19 && type !== "knowledge.delivery.recorded"),
        );
  });

  it("adds the memory effect record, ADR-0696's, and the exchange hold's types at 21, so a writer keeps every type 20 wrote", () => {
    expect(agentMemoryEventSchemaVersion).toBe(21);
    expect(eventTypesV21).toEqual([
      ...eventTypesV20,
      "knowledge.memory.effect_recorded",
      ...agentCommitmentEventTypes,
      ...roomExchangeHoldEventTypes,
    ]);
  });

  it("records a memory entry's effect only from 21, by identifiers and outcomes alone", () => {
    const effect = {
      itemId: `memory_${"f".repeat(24)}`,
      agentId,
      sessionDigest: digest("7"),
      workDigest: digest("8"),
      checks: "failed",
      corrected: true,
      reverted: false,
      occurredAt,
    };
    expect(
      validateSchema("event", envelope("knowledge.memory.effect_recorded", 21, effect)).valid,
    ).toBe(true);
    expect(
      validateSchema("event", envelope("knowledge.memory.effect_recorded", 20, effect)).valid,
    ).toBe(false);
    const sanitized = sanitizeEventPayload("knowledge.memory.effect_recorded", {
      ...effect,
      text: "Merged it.",
    });
    expect(sanitized.payload).toEqual(effect);
    expect(() =>
      sanitizeEventPayload("knowledge.memory.effect_recorded", { ...effect, checks: "flaky" }),
    ).toThrow();
  });

  it("lets a writer move from 16 to 20 directly: 20 holds every type 17 and 18 added", () => {
    expect(eventTypesV20).toEqual(expect.arrayContaining([...eventTypesV17, ...eventTypesV18]));
  });

  it("reads a schema 19 delivery as 0.76.0 wrote it, and keeps 20's fields out of 19", () => {
    // Schema 19 is frozen as shipped in 0.76.0; the adapter and decision arrived with schema 20.
    expect(knowledgeStoreWriteEventSchemaVersion).toBe(20);
    const { adapter, decision, ...shipped } = payloads["knowledge.delivery.recorded"];
    expect([adapter, decision]).toEqual(["claude", "context"]);
    expect(
      validateSchema("event", envelope("knowledge.delivery.recorded", 19, shipped)).valid,
    ).toBe(true);
    expect(sanitizeEventPayload("knowledge.delivery.recorded", shipped).payload).toEqual(shipped);
    for (const later of [
      { ...shipped, adapter: "claude" },
      { ...shipped, decision: "context" },
      { ...shipped, agentId: null },
    ])
      expect(
        validateSchema("event", envelope("knowledge.delivery.recorded", 19, later)).valid,
      ).toBe(false);
    // Schema 20 names the adapter and the decision of every delivery.
    expect(
      validateSchema("event", envelope("knowledge.delivery.recorded", 20, shipped)).valid,
    ).toBe(false);
  });

  it("publishes a rule_profile item only from schema 20", () => {
    const profile = {
      ...payloads["knowledge.version.published"],
      itemChanges: [
        {
          itemId: `profile_${"a".repeat(24)}`,
          kind: "rule_profile",
          change: "added",
          contentHash: digest("9"),
        },
      ],
    };
    expect(
      validateSchema("event", envelope("knowledge.version.published", 19, profile)).valid,
    ).toBe(false);
    expect(
      validateSchema("event", envelope("knowledge.version.published", 20, profile)).valid,
    ).toBe(true);
  });

  it("publishes an agent_memory item only from schema 21", () => {
    const memory = versionWith("agent_memory");
    expect(validateSchema("event", envelope("knowledge.version.published", 20, memory)).valid).toBe(
      false,
    );
    expect(validateSchema("event", envelope("knowledge.version.published", 21, memory)).valid).toBe(
      true,
    );
  });

  it("publishes a knowledge_path item and a canonicalization proposal only from schema 21", () => {
    // ADR-0687: convergence results under store authority (pli_cd614736).
    const path = versionWith("knowledge_path");
    expect(validateSchema("event", envelope("knowledge.version.published", 20, path)).valid).toBe(
      false,
    );
    expect(validateSchema("event", envelope("knowledge.version.published", 21, path)).valid).toBe(
      true,
    );
    const stored = {
      projectId,
      proposalId: `kpr_${"e".repeat(24)}`,
      documentPathDigest: digest("a"),
      kind: "canonicalization",
      state: "stored",
      occurredAt,
    };
    expect(validateSchema("event", envelope("knowledge.proposal.recorded", 20, stored)).valid).toBe(
      false,
    );
    expect(validateSchema("event", envelope("knowledge.proposal.recorded", 21, stored)).valid).toBe(
      true,
    );
    expect(
      validateSchema(
        "event",
        envelope("knowledge.proposal.recorded", 20, { ...stored, kind: "normalization" }),
      ).valid,
    ).toBe(true);
  });

  it("records how a proposal ended from 35 only (ADR-1181)", () => {
    const type = "knowledge.proposal.recorded";
    const ended = {
      projectId,
      proposalId: `kpr_${"e".repeat(24)}`,
      documentPathDigest: digest("a"),
      kind: "freshness",
      state: "ended",
      reasonCode: "conflicts",
      baseHash: digest("b"),
      contentHash: null,
      occurredAt,
    };
    const valid = (version: number, payload: Record<string, unknown>) =>
      validateSchema("event", envelope(type, version as 35, payload)).valid;
    for (const payload of [
      ended,
      { ...ended, reasonCode: "carried", nextProposalId: `kpr_${"f".repeat(24)}` },
    ]) {
      expect(valid(35, payload)).toBe(true);
      expect(valid(34, payload)).toBe(false);
      // The path of a document never enters an event; its digest and the hashes do.
      expect(sanitizeEventPayload(type, { ...payload, path: "docs/a.md" }).payload).toEqual(
        payload,
      );
    }
    const schema = "knowledgeProposalRecordedEventPayload";
    expect(validateSchema(schema, ended).valid).toBe(true);
    expect(validateSchema(schema, { ...ended, reasonCode: "overtaken" }).valid).toBe(false);
    // One new field or reason is enough for an older reader to refuse the event.
    const { baseHash, reasonCode: _reason, contentHash: _content, ...plain } = ended;
    const declined = { ...plain, state: "declined" };
    expect(valid(34, declined)).toBe(true);
    expect(valid(34, { ...declined, baseHash })).toBe(false);
    expect(valid(34, { ...declined, reasonCode: "conflicts" })).toBe(false);
  });

  it("reads any item kind of the pattern from 21, and only the closed set up to 20", () => {
    // A kind a later release adds folds without a new schema (ADR-0693).
    const later = versionWith("team_playbook");
    expect(validateSchema("event", envelope("knowledge.version.published", 21, later)).valid).toBe(
      true,
    );
    expect(sanitizeEventPayload("knowledge.version.published", later).payload).toEqual(later);
    for (const schemaVersion of [19, 20])
      expect(
        validateSchema("event", envelope("knowledge.version.published", schemaVersion, later))
          .valid,
      ).toBe(false);
    for (const kind of ["Team_playbook", "team-playbook", "1kind", "", "k".repeat(49)])
      expect(
        () => sanitizeEventPayload("knowledge.version.published", versionWith(kind)),
        kind,
      ).toThrow();
  });

  it("records memory in a delivery, an observation, and an acknowledgement only from 21", () => {
    const memoryId = `memory_${"f".repeat(24)}`;
    const cases: [KnowledgeStoreEventType, Record<string, unknown>][] = [
      [
        "knowledge.delivery.recorded",
        {
          ...payloads["knowledge.delivery.recorded"],
          selectedMemoryIds: [memoryId],
          loadedMemory: [{ itemId: memoryId, form: "subject", anchors: "stale" }],
          omittedMemory: [{ itemId: `memory_${"e".repeat(24)}`, reason: "against_canon" }],
        },
      ],
      [
        "knowledge.delivery.recorded",
        { ...payloads["knowledge.delivery.recorded"], trigger: "recall" },
      ],
      [
        "knowledge.delivery.observed",
        {
          ...payloads["knowledge.delivery.observed"],
          observedMemoryIds: [memoryId],
          unknownMemoryIds: [],
        },
      ],
      [
        "knowledge.delivery.acknowledged",
        { ...payloads["knowledge.delivery.acknowledged"], appliedMemoryIds: [memoryId] },
      ],
    ];
    for (const [type, payload] of cases) {
      expect(sanitizeEventPayload(type, payload).payload, type).toEqual(payload);
      expect(validateSchema("event", envelope(type, 20, payload)).valid, type).toBe(false);
      expect(validateSchema("event", envelope(type, 21, payload)).valid, type).toBe(true);
    }
    expect(() =>
      sanitizeEventPayload("knowledge.delivery.recorded", {
        ...payloads["knowledge.delivery.recorded"],
        loadedMemory: [{ itemId: memoryId, form: "summary", anchors: "current" }],
      }),
    ).toThrow();
  });

  it("keeps identifiers, digests, and counts, and drops text, paths, and raw session ids", () => {
    for (const type of types) {
      expect(sanitizeEventPayload(type, payloads[type]).payload, type).toEqual(payloads[type]);
      const extra = sanitizeEventPayload(type, {
        ...payloads[type],
        ruleText: "Respond to the owner in Korean.",
        documentPath: "docs/foundation/code-convention.md",
        providerSessionId: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e",
      });
      expect(extra.payload, type).toEqual(payloads[type]);
      expect(extra.redactions.map((redaction) => redaction.path).sort()).toEqual([
        "$.documentPath",
        "$.providerSessionId",
        "$.ruleText",
      ]);
    }
  });

  it("records a delivery to a session no agent identity names, from schema 20", () => {
    const delivery = {
      ...payloads["knowledge.delivery.recorded"],
      agentId: null,
      trigger: "tool_call",
      decision: "deny",
    };
    expect(
      validateSchema("event", envelope("knowledge.delivery.recorded", 20, delivery)).valid,
    ).toBe(true);
  });

  it("refuses payloads outside their closed shapes", () => {
    const invalid: [KnowledgeStoreEventType, Record<string, unknown>][] = [
      ["knowledge.version.published", { ...payloads["knowledge.version.published"], version: 0 }],
      [
        "knowledge.version.published",
        { ...payloads["knowledge.version.published"], itemChanges: [] },
      ],
      [
        "knowledge.version.published",
        {
          ...payloads["knowledge.version.published"],
          itemChanges: [
            {
              itemId: "docs/instructions/generated/rule_a.md",
              kind: "owner_rule",
              change: "added",
              contentHash: digest("3"),
            },
          ],
        },
      ],
      ["knowledge.write.held", { ...payloads["knowledge.write.held"], reason: "offline" }],
      ["knowledge.write.failed", { ...payloads["knowledge.write.failed"], origin: "agent" }],
      // The rule lifecycle: no proposed state or unanswered expiry, a weight changes only by the
      // owner or Lervo, and a violation names its evidence only by ID or digest.
      [
        "knowledge.rule.weight_changed",
        { ...payloads["knowledge.rule.weight_changed"], by: "agent" },
      ],
      [
        "knowledge.rule.state_changed",
        { ...payloads["knowledge.rule.state_changed"], reason: "unanswered" },
      ],
      [
        "knowledge.rule.state_changed",
        { ...payloads["knowledge.rule.state_changed"], toState: "proposed" },
      ],
      ["knowledge.notice.recorded", { ...payloads["knowledge.notice.recorded"], eventRefs: [] }],
      ["knowledge.notice.recorded", { ...payloads["knowledge.notice.recorded"], state: "shown" }],
      [
        "knowledge.rule.state_changed",
        { ...payloads["knowledge.rule.state_changed"], evidenceRefs: ["Respond in Korean."] },
      ],
      // A change Lervo made on its own names its evidence.
      [
        "knowledge.rule.state_changed",
        { ...payloads["knowledge.rule.state_changed"], evidenceRefs: [] },
      ],
      [
        "knowledge.rule.weight_changed",
        { ...payloads["knowledge.rule.weight_changed"], evidenceRefs: [] },
      ],
      [
        "knowledge.rule.violation_observed",
        { ...payloads["knowledge.rule.violation_observed"], evidenceRef: "Respond in Korean." },
      ],
      [
        "knowledge.delivery.recorded",
        { ...payloads["knowledge.delivery.recorded"], trigger: "stop" },
      ],
      [
        "knowledge.delivery.recorded",
        { ...payloads["knowledge.delivery.recorded"], decision: "allow" },
      ],
      [
        "knowledge.delivery.recorded",
        { ...payloads["knowledge.delivery.recorded"], adapter: "Claude Code" },
      ],
      [
        "knowledge.delivery.observed",
        { ...payloads["knowledge.delivery.observed"], evidence: "prepared" },
      ],
      [
        "knowledge.delivery.acknowledged",
        { ...payloads["knowledge.delivery.acknowledged"], sessionDigest: "ses_1" },
      ],
      ["knowledge.action.checked", { ...payloads["knowledge.action.checked"], outcome: "denied" }],
      [
        "knowledge.action.checked",
        { ...payloads["knowledge.action.checked"], versionVerification: "provisional" },
      ],
      [
        "knowledge.proposal.recorded",
        { ...payloads["knowledge.proposal.recorded"], state: "rejected" },
      ],
      [
        "knowledge.intake.turn.dropped",
        { ...payloads["knowledge.intake.turn.dropped"], queueDepth: -1 },
      ],
      [
        "knowledge.migration.recorded",
        { ...payloads["knowledge.migration.recorded"], phase: "cleaned" },
      ],
    ];
    for (const [type, payload] of invalid)
      expect(() => sanitizeEventPayload(type, payload), JSON.stringify(payload)).toThrow();
  });
});
