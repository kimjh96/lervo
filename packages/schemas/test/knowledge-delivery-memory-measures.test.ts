// ADR-0726 "Agent memory performance": a delivery's memory characters and selection time are
// schema 24's; schema 23 stays as it shipped and refuses them. The event envelope gates the fields by
// version, and the payload schema holds their shape.
import { describe, expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;

function delivery(schemaVersion: number, measures: Record<string, unknown>) {
  return {
    eventId: "evt_memory_measure_01",
    projectId: "prj_memory_measure_01",
    runId: "run_memory_measure_01",
    sessionId: "ses_memory_measure_01",
    seq: 1,
    type: "knowledge.delivery.recorded",
    occurredAt: "2026-12-07T00:00:00.000Z",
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
      selectedMemoryIds: [],
      loadedMemory: [],
      omittedMemory: [],
      ...measures,
      occurredAt: "2026-12-07T00:00:00.000Z",
    },
    previousHash: null,
    eventHash: hash,
  };
}

const time = { wallMicroseconds: 1_800, cpuMicroseconds: 900 };

describe("the memory measures on a delivery", () => {
  it("are read from schema 24 and refused below it", () => {
    expect(validateSchema("event", delivery(24, { memoryCharacters: 312 })).valid).toBe(true);
    expect(validateSchema("event", delivery(24, { memorySelection: time })).valid).toBe(true);
    expect(
      validateSchema("event", delivery(24, { memoryCharacters: 0, memorySelection: time })).valid,
    ).toBe(true);
    expect(validateSchema("event", delivery(23, { memoryCharacters: 312 })).valid).toBe(false);
    expect(validateSchema("event", delivery(23, { memorySelection: time })).valid).toBe(false);
    // Both are optional: a delivery without them stays valid at 23 and 24.
    expect(validateSchema("event", delivery(23, {})).valid).toBe(true);
    expect(validateSchema("event", delivery(24, {})).valid).toBe(true);
  });

  it("hold counts only: no negative or fractional count, no missing or extra time field", () => {
    const shape = (measures: Record<string, unknown>) =>
      validateSchema("knowledgeDeliveryRecordedEventPayload", delivery(24, measures).payload).valid;
    expect(shape({ memoryCharacters: 312, memorySelection: time })).toBe(true);
    for (const measures of [
      { memoryCharacters: -1 },
      { memoryCharacters: 1.5 },
      { memoryCharacters: "312" },
      { memorySelection: { wallMicroseconds: 1_800 } },
      { memorySelection: { ...time, cpuMicroseconds: -1 } },
      { memorySelection: { ...time, text: "memory" } },
    ])
      expect(shape(measures), JSON.stringify(measures)).toBe(false);
  });
});
