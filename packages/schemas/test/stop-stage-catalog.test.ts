import { expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;

function payload(stageCatalogVersion: number, stageId: string, child?: string) {
  return {
    executionMode: "unmanaged_terminal",
    workId: null,
    terminalObservationId: "tobs_stopcatalog0001",
    terminalHook: "Stop",
    observationSetId: `stgobs_${"d".repeat(24)}`,
    stageCatalogVersion,
    environmentProfileDigest: hash,
    repositoryProfile: "custom",
    stages: [
      {
        stageId: "total",
        parentStageId: null,
        durationMs: 12.5,
        budgetMs: null,
        outcome: "completed",
        coldState: "unknown",
      },
      {
        stageId,
        parentStageId: "total",
        durationMs: 2.5,
        budgetMs: null,
        outcome: "completed",
        coldState: "unknown",
      },
      ...(child === undefined
        ? []
        : [
            {
              stageId: child,
              parentStageId: stageId,
              durationMs: 1.5,
              budgetMs: null,
              outcome: "completed",
              coldState: "unknown",
            },
          ]),
    ],
  };
}

function envelope(schemaVersion: number, body: unknown) {
  return {
    eventId: "evt_stop_catalog_01",
    projectId: "prj_stop_catalog_01",
    runId: "run_stop_catalog_01",
    sessionId: "ses_stop_catalog_01",
    seq: 1,
    type: "execution.stages.observed",
    occurredAt: "2026-12-08T00:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: hash,
    payload: body,
    previousHash: null,
    eventHash: hash,
  };
}

const valid = (name: string, value: unknown) => validateSchema(name as never, value).valid;

it("names a Stop operation's own stage only in catalog 3", () => {
  expect(valid("executionStagesObservedEventPayload", payload(3, "stop_decision"))).toBe(true);
  expect(valid("executionStagesObservedEventPayload", payload(3, "lifecycle_inspection"))).toBe(
    true,
  );
  expect(valid("executionStagesObservedEventPayload", payload(2, "stop_decision"))).toBe(false);
  expect(valid("executionStagesObservedEventPayload", payload(1, "turn_governance"))).toBe(false);
  expect(valid("executionStagesObservedEventPayload", payload(2, "lifecycle_inspection"))).toBe(
    true,
  );
});

it("carries catalog 3 only in a schema-25 envelope", () => {
  expect(valid("event", envelope(25, payload(3, "stop_decision")))).toBe(true);
  expect(valid("event", envelope(24, payload(3, "stop_decision")))).toBe(false);
  expect(valid("event", envelope(2, payload(3, "lifecycle_inspection")))).toBe(false);
  expect(valid("event", envelope(2, payload(2, "lifecycle_inspection")))).toBe(true);
  expect(valid("event", envelope(25, payload(2, "lifecycle_inspection")))).toBe(true);
});

it("accepts a catalog 3 stage as a parent only in catalog 3", () => {
  const name = "executionStagesObservedEventPayload";
  expect(valid(name, payload(3, "stop_decision", "event_commit"))).toBe(true);
  expect(valid(name, payload(2, "lifecycle_inspection", "event_commit"))).toBe(true);
  // Catalog 2 must not carry a catalog 3 parent, even under a stage it names.
  const parented = payload(2, "lifecycle_inspection", "event_commit");
  parented.stages[2]!.parentStageId = "stop_decision";
  expect(valid(name, parented)).toBe(false);
});
