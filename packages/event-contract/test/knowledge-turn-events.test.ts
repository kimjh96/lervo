import { describe, expect, it } from "vitest";
import {
  eventTypesV22,
  eventTypesV23,
  knowledgeTurnEventTypes,
  validateSchema,
} from "@lervo/schemas";

import { knowledgeStorePayloadAllowlists } from "../src/knowledge-store-payload.js";
import { turnRulesCheckedEventSchemaVersion } from "../src/event-schema-versions.js";
import { sanitizeEventPayload } from "../src/redaction.js";

const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
const occurredAt = "2026-12-06T08:00:00.000Z";
const checked = {
  sessionDigest: digest("1"),
  agentId: `agt_${"c".repeat(24)}`,
  adapter: "claude",
  turnDigest: digest("2"),
  endedBy: "stop",
  version: 559,
  writtenPaths: 3,
  uncheckedWrites: 0,
  heldRuleIds: [`rule_${"a".repeat(24)}`],
  missingRules: [{ itemId: `rule_${"b".repeat(24)}`, reason: "title_only" }],
  uncountedRules: 0,
  occurredAt,
};

function envelope(schemaVersion: number, payload: Record<string, unknown>) {
  return {
    eventId: "evt_turnruleschecked1",
    projectId: "prj_knowledge_store1",
    runId: "run_turnruleschecked1",
    sessionId: "ses_turnruleschecked1",
    seq: 1,
    type: "knowledge.turn.rules_checked",
    occurredAt,
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: digest("0"),
    payload,
    previousHash: null,
    eventHash: digest("0"),
  };
}

describe("a turn's rule check (schema 23, pli_c15a8772)", () => {
  it("is new at 23, so a reader of 22 refuses it", () => {
    expect(turnRulesCheckedEventSchemaVersion).toBe(23);
    expect(eventTypesV23).toEqual([...eventTypesV22, ...knowledgeTurnEventTypes]);
    for (let schemaVersion = 19; schemaVersion <= 23; schemaVersion++)
      expect(
        validateSchema("event", envelope(schemaVersion, checked)).valid,
        `${schemaVersion}`,
      ).toBe(schemaVersion === 23);
  });

  it("requires every field and admits no path or rule text", () => {
    const valid = (payload: unknown) =>
      validateSchema("knowledgeTurnRulesCheckedEventPayload", payload as never).valid;
    expect(valid(checked)).toBe(true);
    expect(valid({ ...checked, agentId: null, endedBy: "next_prompt" })).toBe(true);
    expect(valid({ ...checked, endedBy: "abandoned" })).toBe(true);
    expect(valid({ ...checked, endedBy: "closed" })).toBe(false);
    for (const field of Object.keys(checked))
      expect(valid({ ...checked, [field]: undefined }), field).toBe(false);
    expect(valid({ ...checked, paths: ["apps/cli/src/index.ts"] })).toBe(false);
    expect(valid({ ...checked, heldRuleIds: ["Agents mention each other directly"] })).toBe(false);
    expect(
      valid({ ...checked, missingRules: [{ itemId: checked.heldRuleIds[0], reason: "x" }] }),
    ).toBe(false);
    expect(
      Object.keys(sanitizeEventPayload("knowledge.turn.rules_checked", checked).payload).sort(),
    ).toEqual([...knowledgeStorePayloadAllowlists["knowledge.turn.rules_checked"]].sort());
  });
});
