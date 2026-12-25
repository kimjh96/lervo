// ADR-0855 "Finish a check that missed its deadline": an action check that let its action run
// unchecked names why, a check that finished after its deadline records what it decided, and both
// carry the check's ID. The three fields are schema 29's; schema 28 stays as it shipped and refuses
// them. The envelope gates them by version, and the payload schema holds their shape.
import { describe, expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;
const ID = "lervo-gate.AbCdEf0123";

function check(schemaVersion: number, fields: Record<string, unknown>) {
  return {
    eventId: "evt_action_check_01",
    projectId: "prj_action_check_01",
    runId: "run_action_check_01",
    sessionId: "ses_action_check_01",
    seq: 1,
    type: "knowledge.action.checked",
    occurredAt: "2026-12-19T00:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: hash,
    payload: {
      actor: "unmanaged",
      sessionDigest: hash,
      checkoutDigest: hash,
      action: "commit",
      enforcementPoint: "git_hook",
      acknowledgedRuleSetDigest: null,
      currentRuleSetDigest: hash,
      outcome: "failed_open",
      versionVerification: "verified",
      ...fields,
      occurredAt: "2026-12-19T00:00:00.000Z",
    },
    previousHash: null,
    eventHash: hash,
  };
}

const late = { failedOpenCause: "deadline", checkId: ID, lateOutcome: "held" };

describe("the cause, check ID, and late outcome of an action check", () => {
  it("are read from schema 29 and refused below it", () => {
    expect(validateSchema("event", check(29, late)).valid).toBe(true);
    expect(validateSchema("event", check(29, { failedOpenCause: "lervo_missing" })).valid).toBe(
      true,
    );
    for (const field of [
      { failedOpenCause: "deadline" },
      { checkId: ID },
      { failedOpenCause: "deadline", lateOutcome: "allowed" },
    ])
      expect(validateSchema("event", check(28, field)).valid, JSON.stringify(field)).toBe(false);
    // All three are optional: a check without them stays valid at 28 and 29.
    expect(validateSchema("event", check(28, {})).valid).toBe(true);
    expect(validateSchema("event", check(29, {})).valid).toBe(true);
  });

  it("name a cause only for a check that let its action run unchecked", () => {
    const shape = (fields: Record<string, unknown>) =>
      validateSchema("knowledgeActionCheckedEventPayload", check(29, fields).payload).valid;
    for (const cause of [
      "deadline",
      "lervo_missing",
      "gate_failed",
      "check_failed",
      "session_unreadable",
    ])
      expect(shape({ failedOpenCause: cause }), cause).toBe(true);
    // A check that decided in time carries its ID but no cause and no late outcome.
    expect(shape({ outcome: "held", checkId: ID })).toBe(true);
    for (const fields of [
      { outcome: "allowed", failedOpenCause: "deadline" },
      { outcome: "held", failedOpenCause: "check_failed" },
      { outcome: "held", failedOpenCause: "deadline", lateOutcome: "held" },
      { failedOpenCause: "timeout" },
    ])
      expect(shape(fields), JSON.stringify(fields)).toBe(false);
  });

  it("record a late outcome only for a check that missed its deadline", () => {
    const shape = (fields: Record<string, unknown>) =>
      validateSchema("knowledgeActionCheckedEventPayload", check(29, fields).payload).valid;
    expect(shape({ ...late, lateOutcome: "allowed" })).toBe(true);
    for (const fields of [
      { lateOutcome: "held" },
      { failedOpenCause: "gate_failed", lateOutcome: "held" },
      { ...late, lateOutcome: "failed_open" },
    ])
      expect(shape(fields), JSON.stringify(fields)).toBe(false);
  });

  it("hold a check ID a claim link can be named by, up to a SHA-256 hex digest", () => {
    const shape = (checkId: unknown) =>
      validateSchema("knowledgeActionCheckedEventPayload", check(29, { ...late, checkId }).payload)
        .valid;
    expect(shape("f".repeat(64))).toBe(true);
    for (const checkId of ["", "f".repeat(65), "has space", "a/b", 12])
      expect(shape(checkId), JSON.stringify(checkId)).toBe(false);
  });
});
