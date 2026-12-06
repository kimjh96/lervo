// ADR-0728: the `launch` trigger of `knowledge.delivery.recorded` is schema 23's; schema 22 stays as
// it shipped and refuses it.
import { describe, expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;
const ruleId = `rule_${"a".repeat(24)}`;

function delivery(schemaVersion: number, trigger: string) {
  return {
    eventId: "evt_launch_trigger_01",
    projectId: "prj_launch_trigger_01",
    runId: "run_launch_trigger_01",
    sessionId: "ses_launch_trigger_01",
    seq: 1,
    type: "knowledge.delivery.recorded",
    occurredAt: "2026-12-06T00:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: hash,
    payload: {
      sessionDigest: hash,
      agentId: null,
      adapter: "claude",
      turnDigest: hash,
      version: 1,
      trigger,
      decision: "context",
      selectedRuleIds: [ruleId],
      loadedRuleIds: [ruleId],
      omittedRules: [],
      outputCharacters: 120,
      occurredAt: "2026-12-06T00:00:00.000Z",
    },
    previousHash: null,
    eventHash: hash,
  };
}

describe("the launch delivery trigger", () => {
  it("is read from schema 23 and refused below it", () => {
    expect(validateSchema("event", delivery(23, "launch")).valid).toBe(true);
    expect(validateSchema("event", delivery(22, "launch")).valid).toBe(false);
    expect(validateSchema("event", delivery(21, "launch")).valid).toBe(false);
    // The triggers schema 22 knew stay valid at both.
    expect(validateSchema("event", delivery(22, "session_start")).valid).toBe(true);
    expect(validateSchema("event", delivery(23, "session_start")).valid).toBe(true);
  });
});
