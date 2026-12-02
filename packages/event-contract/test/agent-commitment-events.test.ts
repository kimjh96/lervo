import { describe, expect, it } from "vitest";
import { validateSchema, type EventType } from "@lervo/schemas";

import { agentCommitmentEventSchemaVersion } from "../src/event-schema-versions.js";
import { sanitizeEventPayload } from "../src/redaction.js";

const agentId = `agt_${"a".repeat(24)}`;
const otherAgentId = `agt_${"b".repeat(24)}`;
const providerSessionDigest = `sha256:${"c".repeat(64)}`;
const itemIds = [`memory_${"d".repeat(24)}`, `memory_${"e".repeat(24)}`];
const occurredAt = "2026-12-01T12:00:00.000Z";

const payloads = {
  "agent.commitment.gated": { agentId, providerSessionDigest, itemIds, refusal: 1, occurredAt },
  "agent.commitment.unfinished": { agentId, providerSessionDigest, itemIds, occurredAt },
  "agent.commitment.gate_unchecked": {
    agentId,
    providerSessionDigest,
    reason: "store_unreadable",
    occurredAt,
  },
  "agent.commitment.resumed": {
    agentId,
    itemId: itemIds[0],
    event: "pr_merged",
    anchor: { kind: "pull_request", repository: "kimjh96/lervo", number: 886 },
    fromAgentId: null,
    conversationId: null,
    deliveryId: "3f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
    occurredAt,
  },
  "agent.commitment.woken": {
    agentId,
    itemId: itemIds[0],
    contentHash: `sha256:${"9".repeat(64)}`,
    deliveryId: "3f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
    occurredAt,
  },
  "agent.commitment.wake_delivered": {
    agentId,
    itemId: itemIds[0],
    contentHash: `sha256:${"9".repeat(64)}`,
    deliveryId: "3f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
    occurredAt,
  },
  "room.mention.redirected": {
    mentionId: `mnt_${"f".repeat(24)}`,
    fromWorkspaceId: `wsp_${"1".repeat(24)}`,
    toWorkspaceId: `wsp_${"2".repeat(24)}`,
    providerSessionDigest,
    itemIds: [itemIds[0]],
    occurredAt,
  },
} as const satisfies Partial<Record<EventType, Record<string, unknown>>>;
type CommitmentEventType = keyof typeof payloads;
const types = Object.keys(payloads) as CommitmentEventType[];

function envelope(type: EventType, schemaVersion: number, payload: Record<string, unknown>) {
  return {
    eventId: "evt_commitment00001",
    projectId: "prj_commitment_1",
    runId: "run_commitment_1",
    sessionId: "ses_commitment_1",
    seq: 1,
    type,
    occurredAt,
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: `sha256:${"0".repeat(64)}`,
    payload,
    previousHash: null,
    eventHash: `sha256:${"0".repeat(64)}`,
  };
}

describe("ADR-0696 commitment events (schema 21)", () => {
  it("are event types only from schema 21, so a schema-20 envelope carrying one is refused", () => {
    expect(agentCommitmentEventSchemaVersion).toBe(21);
    for (const type of types)
      for (let schemaVersion = 1; schemaVersion <= 21; schemaVersion++)
        expect(
          validateSchema("event", envelope(type, schemaVersion, payloads[type])).valid,
          `${type} at ${schemaVersion}`,
        ).toBe(schemaVersion === 21);
  });

  it("keep identifiers, names, and times, and drop text and the session's UUID", () => {
    for (const type of types) {
      expect(sanitizeEventPayload(type, payloads[type]).payload).toEqual(payloads[type]);
      const extra = sanitizeEventPayload(type, {
        ...payloads[type],
        text: "I'll merge once CI passes.",
        subject: "release/0.78",
        providerSessionId: "0f8a2c1e-9b7d-4e3f-8a6b-5c4d3e2f1a0b",
        message: "@Orin please review",
      });
      expect(extra.payload, type).toEqual(payloads[type]);
      expect(extra.redactions.map((redaction) => redaction.path).sort()).toEqual([
        "$.message",
        "$.providerSessionId",
        "$.subject",
        "$.text",
      ]);
    }
  });

  it("accept an answer's wait with its agent and conversation, and a tag's wait", () => {
    const resumed = payloads["agent.commitment.resumed"];
    const answered = {
      ...resumed,
      event: "room_answered",
      anchor: null,
      fromAgentId: otherAgentId,
      conversationId: `wsp_${"3".repeat(24)}`,
    };
    expect(sanitizeEventPayload("agent.commitment.resumed", answered).payload).toEqual(answered);
    const tagged = { ...resumed, event: "tag_published", anchor: { kind: "tag", name: "v0.78.0" } };
    expect(sanitizeEventPayload("agent.commitment.resumed", tagged).payload).toEqual(tagged);
    // A gate that could not read the launch records knows no agent, and records none.
    const agentless = {
      ...payloads["agent.commitment.gate_unchecked"],
      agentId: null,
      reason: "launch_records_unreadable",
    };
    expect(sanitizeEventPayload("agent.commitment.gate_unchecked", agentless).payload).toEqual(
      agentless,
    );
    const unchecked = { ...payloads["agent.commitment.gate_unchecked"] };
    for (const reason of ["store_unreadable", "gate_state_unavailable"])
      expect(
        sanitizeEventPayload("agent.commitment.gate_unchecked", { ...unchecked, reason }).payload,
      ).toEqual({ ...unchecked, reason });
  });

  it("refuse payloads outside their closed shapes", () => {
    const gated = payloads["agent.commitment.gated"];
    const resumed = payloads["agent.commitment.resumed"];
    const invalid: [CommitmentEventType, Record<string, unknown>][] = [
      ["agent.commitment.gated", { ...gated, refusal: 0 }],
      ["agent.commitment.gated", { ...gated, refusal: 4 }],
      ["agent.commitment.gated", { ...gated, itemIds: [] }],
      ["agent.commitment.gated", { ...gated, itemIds: ["release/0.78"] }],
      ["agent.commitment.gated", { ...gated, providerSessionDigest: "0f8a2c1e-9b7d" }],
      ["agent.commitment.gated", { ...gated, agentId: "Juno" }],
      ["agent.commitment.unfinished", { ...payloads["agent.commitment.unfinished"], itemIds: [] }],
      [
        "agent.commitment.gate_unchecked",
        { ...payloads["agent.commitment.gate_unchecked"], reason: "timeout" },
      ],
      [
        "agent.commitment.gate_unchecked",
        { ...payloads["agent.commitment.gate_unchecked"], agentId: null },
      ],
      [
        "agent.commitment.gate_unchecked",
        { ...payloads["agent.commitment.gate_unchecked"], reason: "launch_records_unreadable" },
      ],
      ["agent.commitment.resumed", { ...resumed, event: "pr_reopened" }],
      ["agent.commitment.resumed", { ...resumed, anchor: null }],
      ["agent.commitment.resumed", { ...resumed, fromAgentId: otherAgentId }],
      ["agent.commitment.resumed", { ...resumed, event: "room_answered", fromAgentId: null }],
      [
        "agent.commitment.resumed",
        { ...resumed, event: "room_answered", fromAgentId: otherAgentId },
      ],
      ["agent.commitment.resumed", { ...resumed, anchor: { kind: "file", path: "README.md" } }],
      ["agent.commitment.woken", { ...payloads["agent.commitment.woken"], contentHash: "abc" }],
      ["agent.commitment.woken", { ...payloads["agent.commitment.woken"], itemId: "parser/merge" }],
      [
        "agent.commitment.wake_delivered",
        { ...payloads["agent.commitment.wake_delivered"], deliveryId: "a b" },
      ],
      [
        "room.mention.redirected",
        { ...payloads["room.mention.redirected"], toWorkspaceId: "wsp_1" },
      ],
    ];
    for (const [type, payload] of invalid)
      expect(() => sanitizeEventPayload(type, payload), JSON.stringify(payload)).toThrow();
  });
});
