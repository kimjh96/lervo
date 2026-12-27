// ADR-0853: the forms of the rules a delivery carried, the kinds of the calls it answered, and when
// its context was last emptied are schema 31's, and which context of the session it went to is schema
// 34's (ADR-1021); every earlier schema stays as it shipped and refuses them.
import { describe, expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;
const ruleId = `rule_${"a".repeat(24)}`;

function delivery(schemaVersion: number, fields: Record<string, unknown>) {
  return {
    eventId: "evt_rule_forms_0001",
    projectId: "prj_rule_forms_0001",
    runId: "run_rule_forms_0001",
    sessionId: "ses_rule_forms_0001",
    seq: 1,
    type: "knowledge.delivery.recorded",
    occurredAt: "2026-12-22T00:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: hash,
    payload: {
      sessionDigest: hash,
      agentId: null,
      adapter: "claude",
      turnDigest: hash,
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [],
      loadedRuleIds: [],
      omittedRules: [],
      outputCharacters: 120,
      ...fields,
      occurredAt: "2026-12-22T00:00:00.000Z",
    },
    previousHash: null,
    eventHash: hash,
  };
}
const valid = (version: number, fields: Record<string, unknown>) =>
  validateSchema("event", delivery(version, fields)).valid;

describe("the rule forms and call kinds of a delivery", () => {
  it("are read from schema 31 and refused below it", () => {
    for (const fields of [
      { ruleForms: [{ ruleId, form: "title" }] },
      { callKinds: ["read"] },
      { contextStartedAt: "2026-12-22T00:00:00.000Z" },
    ]) {
      expect(valid(31, fields)).toBe(true);
      expect(valid(30, fields)).toBe(false);
    }
    expect(valid(31, {})).toBe(true);
  });

  it("name the context the answer went to from schema 34, and are refused with it below", () => {
    for (const subagentDigest of [null, hash]) {
      expect(valid(34, { subagentDigest })).toBe(true);
      expect(valid(33, { subagentDigest })).toBe(false);
    }
    // A caller that cannot tell whose context it was leaves the field out.
    expect(valid(34, {})).toBe(true);
  });

  it("refuse a form or a kind outside the contract, and any other word", () => {
    const shape = (fields: Record<string, unknown>) =>
      validateSchema("knowledgeDeliveryRecordedEventPayload", delivery(31, fields).payload).valid;
    expect(shape({ ruleForms: [{ ruleId, form: "id" }], callKinds: ["unknown"] })).toBe(true);
    for (const fields of [
      { ruleForms: [{ ruleId, form: "summary" }] },
      { ruleForms: [{ ruleId }] },
      { ruleForms: [{ ruleId, form: "full", title: "words" }] },
      { callKinds: ["git status"] },
      { contextStartedAt: "startup" },
      { subagentDigest: "agent-1" },
    ])
      expect(shape(fields), JSON.stringify(fields)).toBe(false);
  });
});
