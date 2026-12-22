import { describe, expect, it } from "vitest";
import { validateSchema } from "@lervo/schemas";
import { sanitizeEventPayload } from "../src/redaction.js";

const hash = `sha256:${"a".repeat(64)}`;
const prepared = {
  observationId: "tobs_stopshown00001",
  executionMode: "unmanaged",
  providerSessionDigest: `sha256:${"b".repeat(64)}`,
  providerTurnDigest: null,
  sourceSnapshotId: `ksnap_${"c".repeat(24)}`,
  queryDigest: `sha256:${"d".repeat(64)}`,
  contextHash: `sha256:${"e".repeat(64)}`,
  recommendationCount: 0,
  loadedDocuments: [],
} as const;

function envelope(schemaVersion: number, payload: Record<string, unknown>) {
  return {
    eventId: "evt_stopshown000001",
    projectId: "prj_stop_shown_0001",
    runId: "run_stop_shown_0001",
    sessionId: "ses_stop_shown_0001",
    seq: 1,
    type: "terminal.context.prepared",
    occurredAt: "2026-12-19T09:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: hash,
    payload,
    previousHash: null,
    eventHash: hash,
  };
}

describe("the convergence stop a prepared turn carried (schema 27, ADR-0852)", () => {
  const shown = {
    ...prepared,
    convergenceStopShown: {
      since: "2026-11-29T22:42:24.000Z",
      reason: "knowledge_verification_failed",
    },
  };

  it("is readable from schema 27, while a prepared context without it stays readable", () => {
    for (let schemaVersion = 1; schemaVersion <= 27; schemaVersion++) {
      expect(validateSchema("event", envelope(schemaVersion, shown)).valid).toBe(
        schemaVersion >= 27,
      );
      expect(validateSchema("event", envelope(schemaVersion, prepared)).valid).toBe(true);
    }
  });

  it("keeps an unknown start or reason as null", () => {
    for (const convergenceStopShown of [
      shown.convergenceStopShown,
      { since: null, reason: "knowledge_verification_failed" },
      { since: "2026-11-29T22:42:24.000Z", reason: null },
      { since: null, reason: null },
    ]) {
      const payload = { ...prepared, convergenceStopShown };
      expect(sanitizeEventPayload("terminal.context.prepared", payload).payload).toEqual(payload);
    }
  });

  it("refuses the line's text, extra keys, and missing fields", () => {
    for (const convergenceStopShown of [
      "Lervo health: a knowledge stop in the last seven days lasted 38 hours",
      { since: "2026-11-29T22:42:24.000Z" },
      { reason: "knowledge_verification_failed" },
      { since: "yesterday", reason: "knowledge_verification_failed" },
      { since: null, reason: "" },
      { since: null, reason: "x".repeat(257) },
      { since: null, reason: null, line: "Lervo health: a knowledge stop" },
    ])
      expect(
        () =>
          sanitizeEventPayload("terminal.context.prepared", { ...prepared, convergenceStopShown }),
        JSON.stringify(convergenceStopShown),
      ).toThrow();
  });
});
