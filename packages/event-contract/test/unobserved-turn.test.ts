import { describe, expect, it } from "vitest";
import { validateSchema } from "@lervo/schemas";
import { sanitizeEventPayload } from "../src/redaction.js";
import { unobservedTurnEventSchemaVersion } from "../src/event-schema-versions.js";

const hash = `sha256:${"a".repeat(64)}`;
const cachedTurn = {
  observationId: `tobs_${"b".repeat(32)}`,
  providerSessionDigest: hash,
  contextStatus: "cached_base_delivered",
  baseDeliveryReason: "declined_busy",
  baseContentDigest: `sha256:${"c".repeat(64)}`,
  basePreparedAt: "2026-11-29T07:00:00.000Z",
  baseDeliveredAt: "2026-11-29T07:04:00.000Z",
  providerInjectionStatus: "unobserved",
  providerUseStatus: "unknown",
  ending: "stop_hook",
  repositoryObservation: "unobserved",
  repositoryUnobservedReason: "no_prepared_snapshot",
} as const;
const unobservedEnd = {
  observationId: "tobs_unobserved0001",
  contextEventId: "evt_unobserved0001",
  referenceEventIds: [],
  referenceCount: 0,
  selectedCount: 0,
  pathMentionCount: 0,
  referenceTelemetry: "unavailable",
  lifecycleStatus: "not_inspected",
  completionResult: "not_checked",
  ending: "next_prompt",
  repositoryObservation: "unobserved",
  repositoryUnobservedReason: "cached_base_boundary",
  providerSessionDigest: hash,
  providerTurnDigest: null,
} as const;
const observedGroup = {
  repositoryRevisionBefore: hash,
  repositoryRevisionAfter: hash,
  repositoryChanged: false,
  finalWorkstreamId: null,
  finalWorkstreamRevision: null,
  finalWorkstreamSnapshotHash: null,
} as const;

function envelope(type: string, schemaVersion: number, payload: Record<string, unknown>) {
  return {
    eventId: "evt_unobservedturn01",
    projectId: "prj_unobserved_turn",
    runId: `run_unmanaged_${"a".repeat(24)}`,
    sessionId: `ses_unmanaged_${"a".repeat(24)}`,
    seq: 1,
    type,
    occurredAt: "2026-11-29T07:05:00.000Z",
    actor: { kind: "provider", provider: "claude" },
    schemaVersion,
    policyVersion: hash,
    payload,
    previousHash: null,
    eventHash: hash,
  };
}

const valid = (type: string, schemaVersion: number, payload: Record<string, unknown>) =>
  validateSchema("event", envelope(type, schemaVersion, payload)).valid;

describe("a turn answered from the cached base (schema 17, ADR-0669)", () => {
  it("is an event type only from schema 17", () => {
    expect(unobservedTurnEventSchemaVersion).toBe(17);
    for (let schemaVersion = 1; schemaVersion <= 17; schemaVersion++)
      expect(
        valid("terminal.turn.cached_base_observed", schemaVersion, cachedTurn),
        String(schemaVersion),
      ).toBe(schemaVersion >= 17);
  });

  it("claims only the delivery, and keeps digests, codes, and times", () => {
    const screen = (payload: Record<string, unknown>) =>
      sanitizeEventPayload("terminal.turn.cached_base_observed", payload);
    expect(screen(cachedTurn).payload).toEqual(cachedTurn);
    for (const payload of [
      { ...cachedTurn, contextStatus: "selected" },
      { ...cachedTurn, providerUseStatus: "used" },
      { ...cachedTurn, providerInjectionStatus: "observed" },
      { ...cachedTurn, repositoryObservation: "observed" },
      { ...cachedTurn, baseDeliveryReason: "declined_runtime_mismatch" },
      { ...cachedTurn, baseContentDigest: "not-a-digest" },
    ])
      expect(() => screen(payload)).toThrow();
    const extra = screen({
      ...cachedTurn,
      prompt: "fix the form",
      additionalContext: "Lervo cached base context",
      path: "src/login.ts",
    });
    expect(extra.payload).toEqual(cachedTurn);
    expect(extra.redactions.map((redaction) => redaction.path).sort()).toEqual([
      "$.additionalContext",
      "$.path",
      "$.prompt",
    ]);
  });
});

describe("a settled turn whose change was not observed (schema 17, ADR-0669)", () => {
  const screen = (payload: Record<string, unknown>) =>
    sanitizeEventPayload("terminal.turn.observed", payload);

  it("records how it ended and why its change is unobserved", () => {
    expect(screen(unobservedEnd).payload).toEqual(unobservedEnd);
    const expired = {
      ...unobservedEnd,
      ending: "expired",
      repositoryUnobservedReason: "no_end_snapshot",
    };
    expect(screen(expired).payload).toEqual(expired);
  });

  it("never pairs an unobserved change with revisions, a Stop, or an inspected lifecycle", () => {
    for (const payload of [
      { ...unobservedEnd, ...observedGroup },
      { ...unobservedEnd, repositoryChanged: false },
      { ...unobservedEnd, ending: "stop_hook", completionResult: "allowed" },
      { ...unobservedEnd, lifecycleStatus: "current" },
      { ...unobservedEnd, repositoryUnobservedReason: undefined },
      { ...unobservedEnd, repositoryUnobservedReason: "guessed" },
      // A lifecycle that was not inspected, or an unobserved reason, needs the unobserved change.
      { ...unobservedEnd, repositoryObservation: undefined, repositoryUnobservedReason: undefined },
      { ...unobservedEnd, repositoryObservation: undefined, lifecycleStatus: "current" },
    ])
      expect(() => screen(JSON.parse(JSON.stringify(payload)))).toThrow();
    const ended = { ...unobservedEnd, ending: undefined };
    expect(() => screen(JSON.parse(JSON.stringify(ended)))).toThrow();
  });

  it("stays out of the envelope versions older readers accept", () => {
    const expired = {
      ...unobservedEnd,
      ending: "expired",
      repositoryUnobservedReason: "no_end_snapshot",
    };
    // An expired ending with an observed change is valid payload, but still schema 17 only.
    const expiredObserved = {
      ...expired,
      lifecycleStatus: "current",
      repositoryObservation: undefined,
      repositoryUnobservedReason: undefined,
      ...observedGroup,
    };
    for (let schemaVersion = 1; schemaVersion <= 17; schemaVersion++) {
      for (const payload of [unobservedEnd, expired, JSON.parse(JSON.stringify(expiredObserved))])
        expect(
          valid("terminal.turn.observed", schemaVersion, payload),
          `${schemaVersion} ${payload.ending}`,
        ).toBe(schemaVersion >= 17);
    }
    // The schema-12 shape stays readable from 12 on.
    const settled = { ...expiredObserved, ending: "next_prompt" };
    expect(valid("terminal.turn.observed", 12, JSON.parse(JSON.stringify(settled)))).toBe(true);
  });
});
