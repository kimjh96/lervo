import { expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;

function payload(failure: Record<string, unknown>) {
  return {
    executionMode: "unmanaged_terminal",
    workId: null,
    terminalObservationId: "tobs_failurecause0001",
    terminalHook: "UserPromptSubmit",
    observationSetId: `stgobs_${"d".repeat(24)}`,
    stageCatalogVersion: 1,
    environmentProfileDigest: hash,
    repositoryProfile: "custom",
    stages: [
      {
        stageId: "total",
        parentStageId: null,
        durationMs: 12.5,
        budgetMs: null,
        outcome: "failed",
        coldState: "unknown",
      },
    ],
    ...failure,
  };
}

function envelope(schemaVersion: number, body: unknown) {
  return {
    eventId: "evt_failure_cause_01",
    projectId: "prj_failure_cause_01",
    runId: "run_failure_cause_01",
    sessionId: "ses_failure_cause_01",
    seq: 1,
    type: "execution.stages.observed",
    occurredAt: "2026-12-27T00:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: hash,
    payload: body,
    previousHash: null,
    eventHash: hash,
  };
}

const valid = (name: string, value: unknown) => validateSchema(name as never, value).valid;
const failureReason = "knowledge_inspection_failed";
const accepts = (failureCause: unknown) =>
  valid("executionStagesObservedEventPayload", payload({ failureReason, failureCause }));

it("takes names and numbers of an error, and null for a code no error carried", () => {
  expect(accepts({ code: "ERR_SQLITE_ERROR", errorName: "Error", resultCode: 5 })).toBe(true);
  expect(accepts({ code: null, inspection: "workstream_state_invalid" })).toBe(true);
});

it("refuses anything that could hold words, a path, or an unnamed failure", () => {
  expect(accepts({ code: "/Users/someone/file" })).toBe(false);
  expect(accepts({ code: null, errorName: "two words" })).toBe(false);
  expect(accepts({ code: null, message: "private" })).toBe(false);
  expect(accepts({ errorName: "Error" })).toBe(false);
  expect(
    valid("executionStagesObservedEventPayload", payload({ failureCause: { code: null } })),
  ).toBe(false);
});

it("keeps the cause out of the envelope versions older readers accept", () => {
  const failed = payload({ failureReason, failureCause: { code: null } });
  expect(valid("event", envelope(33, failed))).toBe(true);
  expect(valid("event", envelope(32, failed))).toBe(false);
  expect(valid("event", envelope(32, payload({ failureReason })))).toBe(true);
});
