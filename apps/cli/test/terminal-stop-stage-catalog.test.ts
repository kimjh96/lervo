import { expect, it, vi } from "vitest";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  validateSchema,
  type ExecutionStagesObservedEventPayload,
  type TerminalHookFailureReason,
} from "@lervo/schemas";
import { budgetTerminalStages, TerminalHookFailure } from "../src/terminal-hook-budget.js";
import { foldTerminalStopStages } from "../src/terminal-stage-catalog.js";
import { recordTerminalStageObservation } from "../src/terminal-stage-persistence.js";
import {
  createTerminalStageObservation,
  type TerminalStageObservationPort,
} from "../src/terminal-stage-observation.js";

const hash = `sha256:${"a".repeat(64)}`;
const stopStages = [
  "session_checkpoint",
  "stop_reconciliation",
  "turn_expectation",
  "stop_decision",
  "lifecycle_inspection",
  "turn_governance",
  "context_outcomes",
] as const;

/** Records a `Stop`'s stage observation for a writer at `writer`, and returns the event. */
async function persistStop(
  timing: TerminalStageObservationPort,
  writer: number,
  failureReason?: TerminalHookFailureReason,
) {
  const append = vi.fn();
  const storage = {
    writableEventSchemaVersion: writer,
    manifest: { projectId: "prj_stop_catalog_1" },
    artifacts: { has: async () => true },
    events: { append },
  } as unknown as ProjectStorage;
  await recordTerminalStageObservation({
    root: "/repository",
    coordinates: { runId: "run_stop_catalog_1", sessionId: "ses_stop_catalog_1" },
    observationId: "tobs_stopcatalog0001",
    hookEvent: "Stop",
    timing,
    outcome: failureReason === undefined ? "completed" : "failed",
    ...(failureReason === undefined ? {} : { failureReason }),
    policyVersion: hash,
    storage,
  });
  expect(append).toHaveBeenCalledTimes(1);
  return append.mock.calls[0]![0] as {
    schemaVersion: number;
    payload: ExecutionStagesObservedEventPayload;
  };
}

async function recordStop(writer: number) {
  const timing = Object.assign(createTerminalStageObservation(hash), {
    delivery: () => ({ channel: "context_server", answerMilliseconds: 84 }) as const,
  });
  for (const stage of stopStages) await timing.measure(stage, async () => undefined);
  return persistStop(timing, writer);
}

function stage(stageId: string, durationMs: number, outcome = "completed") {
  return {
    stageId,
    parentStageId: "total",
    durationMs,
    budgetMs: null,
    outcome,
    coldState: "unknown",
  } as ExecutionStagesObservedEventPayload["stages"][number];
}

it("records each Stop operation under its own stage once the writer is at schema 25", async () => {
  const event = await recordStop(25);
  expect(event.schemaVersion).toBe(25);
  expect(event.payload.stageCatalogVersion).toBe(3);
  expect(event.payload.stages.map((item) => item.stageId).sort()).toEqual(
    [...stopStages, "total"].sort(),
  );
  expect(validateSchema("executionStagesObservedEventPayload", event.payload).valid).toBe(true);
});

it("records catalog 2, with the four lifecycle operations as one stage, for an older writer", async () => {
  const event = await recordStop(24);
  expect(event.schemaVersion).toBe(13);
  expect(event.payload.stageCatalogVersion).toBe(2);
  expect(event.payload.stages.map((item) => item.stageId).sort()).toEqual([
    "lifecycle_inspection",
    "total",
  ]);
  expect(validateSchema("executionStagesObservedEventPayload", event.payload).valid).toBe(true);
});

it("folds catalog 3 into catalog 2 by summed duration and worst outcome", () => {
  const payload = {
    executionMode: "unmanaged_terminal",
    workId: null,
    terminalObservationId: "tobs_stopcatalog0001",
    terminalHook: "Stop",
    observationSetId: `stgobs_${"d".repeat(24)}`,
    stageCatalogVersion: 3,
    environmentProfileDigest: hash,
    repositoryProfile: "custom",
    stages: [
      { ...stage("total", 9_000), parentStageId: null },
      stage("repository_discovery", 500),
      stage("session_checkpoint", 2_000),
      stage("stop_reconciliation", 1_000.25),
      stage("turn_expectation", 300.5),
      stage("stop_decision", 4_000),
      stage("lifecycle_inspection", 600, "failed"),
      stage("turn_governance", 50.125),
      stage("context_outcomes", 20),
    ],
  } as ExecutionStagesObservedEventPayload;
  const folded = foldTerminalStopStages(payload);
  expect(folded.stageCatalogVersion).toBe(2);
  expect(folded.stages).toEqual([
    { ...stage("total", 9_000), parentStageId: null },
    stage("repository_discovery", 500),
    stage("lifecycle_inspection", 1_970.875, "failed"),
  ]);
  expect(payload.stages).toHaveLength(9);
});

it("reports a failed Stop operation as a lifecycle inspection failure", async () => {
  for (const name of ["stop_reconciliation", "turn_expectation", "context_outcomes"] as const) {
    const timing = budgetTerminalStages(createTerminalStageObservation(hash));
    const failure = await timing
      .measure(name, () => Promise.reject(new Error("boom")))
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TerminalHookFailure);
    expect((failure as TerminalHookFailure).code).toBe("lifecycle_inspection_failed");
  }
});

it("only times the checkpoint and the stop decision, so a late hook keeps its block reason", async () => {
  const observation = createTerminalStageObservation(hash);
  // Past the hook's shared 10 s stage deadline.
  const timing = budgetTerminalStages(observation, performance.now() - 10_500);
  const late = await timing
    .measure("turn_expectation", async () => null)
    .catch((error: unknown) => error);
  expect((late as TerminalHookFailure).code).toBe("hook_deadline_exceeded");
  expect(await timing.observe("session_checkpoint", async () => undefined)).toBeUndefined();
  expect(await timing.observe("stop_decision", async () => "Lervo holds this turn.")).toBe(
    "Lervo holds this turn.",
  );
  // An error is the operation's own, not a hook failure, and cancels no later stage.
  const own = new Error("own");
  await expect(timing.observe("stop_decision", () => Promise.reject(own))).rejects.toBe(own);
  const result = observation.finalize("tobs_stopcatalog0002", "Stop", "completed")!;
  const recorded = result.payload.stages.filter((item) =>
    ["session_checkpoint", "stop_decision"].includes(item.stageId),
  );
  expect(recorded.map((item) => item.stageId).sort()).toEqual([
    "session_checkpoint",
    "stop_decision",
  ]);
});

it("records a Stop whose reconciliation a deadline cut while a write inside it ran", async () => {
  const observation = Object.assign(createTerminalStageObservation(hash), {
    delivery: () => ({ channel: "context_server", answerMilliseconds: 84 }) as const,
  });
  // The hook's shared 10 s stage deadline falls 40 ms from now.
  const timing = budgetTerminalStages(observation, performance.now() - 10_000 + 40);
  let finishWrite: () => void = () => undefined;
  const write = new Promise<void>((resolve) => (finishWrite = resolve));
  const cut = await timing
    .measure("stop_reconciliation", () =>
      timing.observeChild("reconciliation_lease", "stop_reconciliation", () => write),
    )
    .catch((error: unknown) => error);
  expect((cut as TerminalHookFailure).code).toBe("hook_deadline_exceeded");

  const event = await persistStop(timing, 27, "hook_deadline_exceeded");
  expect(event.payload.stageCatalogVersion).toBe(4);
  expect(validateSchema("executionStagesObservedEventPayload", event.payload).valid).toBe(true);
  const stages = Object.fromEntries(event.payload.stages.map((item) => [item.stageId, item]));
  expect(stages.stop_reconciliation?.outcome).toBe("failed");
  expect(stages.reconciliation_lease).toMatchObject({
    parentStageId: "stop_reconciliation",
    outcome: "cancelled",
  });
  // The write goes on and ends after the record; that changes nothing recorded.
  finishWrite();
  await write;
  const later = observation.finalize("tobs_stopcatalog0001", "Stop", "failed");
  expect(later?.payload.stages).toEqual(event.payload.stages);
});

it("runs the next Stop stage after a reconciliation operation fails", async () => {
  const timing = budgetTerminalStages(createTerminalStageObservation(hash));
  const own = new Error("listing unreadable");
  const failure = await timing
    .measure("stop_reconciliation", () =>
      timing.observeChild("reconciliation_listing", "stop_reconciliation", () =>
        Promise.reject(own),
      ),
    )
    .catch((error: unknown) => error);
  // The child's error is its own; the parent's failure mapping names the stage that held it.
  expect((failure as TerminalHookFailure).code).toBe("lifecycle_inspection_failed");

  const fresh = budgetTerminalStages(createTerminalStageObservation(hash));
  await expect(
    fresh.measure("stop_reconciliation", () =>
      fresh
        .observeChild("reconciliation_listing", "stop_reconciliation", () => Promise.reject(own))
        .catch((error: unknown) => (error === own ? "unverified" : "rewrapped")),
    ),
  ).resolves.toBe("unverified");
  await expect(fresh.measure("turn_expectation", async () => "ran")).resolves.toBe("ran");
});
