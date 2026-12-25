import { describe, expect, it } from "vitest";
import { validateSchema } from "@lervo/schemas";
import { sanitizeEventPayload } from "../src/redaction.js";

const hash = `sha256:${"a".repeat(64)}`;
const sessionDigest = `sha256:${"b".repeat(64)}`;

function envelope(type: string, schemaVersion: number, payload: Record<string, unknown>) {
  return {
    eventId: "evt_knowledgeuse0001",
    projectId: "prj_knowledge_use_01",
    runId: "run_knowledge_use_01",
    sessionId: "ses_knowledge_use_01",
    seq: 1,
    type,
    occurredAt: "2026-12-19T10:00:00.000Z",
    actor: { kind: "agent", provider: "claude" },
    schemaVersion,
    policyVersion: hash,
    payload,
    previousHash: null,
    eventHash: hash,
  };
}

const answered = {
  providerSessionDigest: sessionDigest,
  providerTurnDigest: null,
  contextEventId: "evt_turncontext00001",
  purposeDigest: hash,
  outcome: "answered",
  failureCode: null,
  sourceCount: 3,
  durationMs: 412,
};

describe("a recorded knowledge query run (schema 28, ADR-0852 section 5)", () => {
  it("is readable from schema 28 only", () => {
    for (let schemaVersion = 1; schemaVersion <= 28; schemaVersion++)
      expect(
        validateSchema("event", envelope("knowledge.query.answered", schemaVersion, answered))
          .valid,
      ).toBe(schemaVersion >= 28);
  });

  it("keeps each outcome's source count and failure code consistent", () => {
    for (const payload of [
      answered,
      { ...answered, outcome: "no_sources", sourceCount: 0 },
      { ...answered, outcome: "context_budget_exceeded", sourceCount: 0 },
      { ...answered, outcome: "failed", sourceCount: 0, failureCode: "knowledge_store_locked" },
      {
        ...answered,
        providerSessionDigest: null,
        contextEventId: null,
        outcome: "no_sources",
        sourceCount: 0,
      },
    ])
      expect(sanitizeEventPayload("knowledge.query.answered", payload).payload).toEqual(payload);
    for (const payload of [
      { ...answered, sourceCount: 0 },
      { ...answered, outcome: "no_sources" },
      { ...answered, outcome: "failed", sourceCount: 0 },
      { ...answered, failureCode: "knowledge_store_locked" },
      { ...answered, outcome: "failed", sourceCount: 0, failureCode: "Store Locked" },
      { ...answered, providerSessionDigest: null },
      { ...answered, durationMs: -1 },
    ])
      expect(
        () => sanitizeEventPayload("knowledge.query.answered", payload),
        JSON.stringify(payload),
      ).toThrow();
  });

  it("never carries the query sentence", () => {
    expect(
      sanitizeEventPayload("knowledge.query.answered", {
        ...answered,
        query: "how do we release the CLI",
      }).payload,
    ).toEqual(answered);
  });
});

const observed = {
  observationId: "tobs_knowledgeuse01",
  contextEventId: "evt_turncontext00001",
  referenceEventIds: [],
  referenceCount: 0,
  referenceTelemetry: "observed",
  lifecycleStatus: "current",
  completionResult: "allowed",
  providerSessionDigest: sessionDigest,
  providerTurnDigest: null,
};

describe("the selected sources a turn read itself (schema 28, ADR-0852 section 5)", () => {
  const read = {
    origin: "agent_read",
    status: "observed",
    documentIds: ["doc_path_0123456789abcdef01234567"],
    readCount: 4,
  };
  const unknown = { origin: "agent_read", status: "unknown", reason: "transcript_truncated" };

  it("is readable from schema 28, while a turn without it stays readable", () => {
    for (let schemaVersion = 1; schemaVersion <= 28; schemaVersion++) {
      for (const loaded of [read, unknown])
        expect(
          validateSchema(
            "event",
            envelope("terminal.turn.observed", schemaVersion, { ...observed, loaded }),
          ).valid,
        ).toBe(schemaVersion >= 28);
      expect(
        validateSchema("event", envelope("terminal.turn.observed", schemaVersion, observed)).valid,
      ).toBe(true);
    }
  });

  it("names a read or the reason it is unknown, never both and never an empty unknown", () => {
    for (const loaded of [read, unknown, { ...read, documentIds: [], readCount: 0 }])
      expect(
        sanitizeEventPayload("terminal.turn.observed", { ...observed, loaded }).payload,
      ).toEqual({ ...observed, loaded });
    for (const loaded of [
      { ...read, reason: "transcript_truncated" },
      { ...unknown, documentIds: [] },
      { origin: "agent_read", status: "unknown" },
      { ...read, origin: "hook" },
      { ...read, documentIds: ["docs/decision.md"] },
      { ...unknown, reason: "not_measured" },
      { ...read, paths: ["/Users/someone/decision.md"] },
    ])
      expect(
        () => sanitizeEventPayload("terminal.turn.observed", { ...observed, loaded }),
        JSON.stringify(loaded),
      ).toThrow();
  });
});
