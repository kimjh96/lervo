// ADR-0898: a turn's link to its knowledge deliveries is schema 32's; every earlier schema stays as it
// shipped and refuses it.
import { describe, expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;

function turn(schemaVersion: number, fields: Record<string, unknown>) {
  return {
    eventId: "evt_turn_link_0001",
    projectId: "prj_turn_link_0001",
    runId: "run_turn_link_0001",
    sessionId: "ses_turn_link_0001",
    seq: 1,
    type: "terminal.turn.observed",
    occurredAt: "2026-12-22T00:00:00.000Z",
    actor: { kind: "provider", provider: "claude" },
    schemaVersion,
    policyVersion: hash,
    payload: {
      observationId: "tobs_turn_link_0001",
      contextEventId: "evt_context_link_0001",
      referenceEventIds: [],
      referenceCount: 0,
      referenceTelemetry: "observed",
      lifecycleStatus: "current",
      completionResult: "allowed",
      repositoryRevisionBefore: hash,
      repositoryRevisionAfter: hash,
      repositoryChanged: false,
      finalWorkstreamId: null,
      finalWorkstreamRevision: null,
      finalWorkstreamSnapshotHash: null,
      providerSessionDigest: hash,
      providerTurnDigest: null,
      ...fields,
    },
    previousHash: null,
    eventHash: hash,
  };
}
const valid = (version: number, fields: Record<string, unknown>) =>
  validateSchema("event", turn(version, fields)).valid;

const shape = (fields: Record<string, unknown>) =>
  validateSchema("terminalTurnObservedEventPayload", turn(32, fields).payload).valid;

describe("a turn's knowledge link", () => {
  it("is read from schema 32 and refused below it", () => {
    for (const startSeq of [0, 41, null]) {
      const link = { knowledgeLink: { sessionDigest: hash, startSeq } };
      expect(valid(32, link)).toBe(true);
      expect(valid(31, link)).toBe(false);
    }
    expect(valid(32, {})).toBe(true);
    expect(valid(31, {})).toBe(true);
  });

  it("refuses a session named in the clear, a missing or negative start, and any other field", () => {
    for (const knowledgeLink of [
      { sessionDigest: "session-1", startSeq: 1 },
      { sessionDigest: hash },
      { sessionDigest: hash, startSeq: -1 },
      { sessionDigest: hash, startSeq: 1, prompt: "words" },
    ])
      expect(shape({ knowledgeLink }), JSON.stringify(knowledgeLink)).toBe(false);
    expect(shape({ knowledgeLink: { sessionDigest: hash, startSeq: 1 } })).toBe(true);
  });
});
