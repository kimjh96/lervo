// ADR-0772 through the real hook path: a prompt and its `Stop` run through the CLI, and the
// recorded stage observations name each `Stop` operation, or fold them for an older writer.
import type { ExecutionStagesObservedEventPayload } from "@lervo/schemas";
import { terminalStopStageIds } from "@lervo/schemas";
import { afterEach, expect, it } from "vitest";

import {
  removeTerminalHookRepositories,
  terminalEvents,
  terminalHook,
  terminalHookRepository,
} from "./terminal-hook-repository-fixture.js";

afterEach(removeTerminalHookRepositories);

const session = { session_id: "stage-path-session", turn_id: "turn-1" };

/** Runs one prompt and its `Stop`, and returns each hook's stage observation. */
async function promptAndStop(schema: number) {
  const root = await terminalHookRepository(schema);
  await terminalHook(root, {
    hook_event_name: "UserPromptSubmit",
    ...session,
    prompt: "Raise the password limit.",
  });
  await terminalHook(root, {
    hook_event_name: "Stop",
    ...session,
    last_assistant_message: "Done.",
  });
  const observed = await terminalEvents(root, ["execution.stages.observed"]);
  const of = (hook: "UserPromptSubmit" | "Stop") => {
    const events = observed.filter((event) => event.payload.terminalHook === hook);
    expect(events, hook).toHaveLength(1);
    const [event] = events;
    return {
      schemaVersion: event!.schemaVersion,
      payload: event!.payload as ExecutionStagesObservedEventPayload,
      stageIds: new Set(
        (event!.payload as ExecutionStagesObservedEventPayload).stages.map((item) => item.stageId),
      ),
    };
  };
  return { prompt: of("UserPromptSubmit"), stop: of("Stop") };
}

it("records each Stop operation under its own catalog 3 stage at writer schema 25", async () => {
  const { prompt, stop } = await promptAndStop(25);
  expect(stop.schemaVersion).toBe(25);
  expect(stop.payload.stageCatalogVersion).toBe(3);
  for (const stageId of terminalStopStageIds) expect(stop.stageIds, stageId).toContain(stageId);
  expect(stop.payload.stages.every((item) => item.outcome === "completed")).toBe(true);
  // A prompt measures no catalog 3 stage, so it keeps catalog 2 at the same writer.
  expect(prompt.payload.stageCatalogVersion).toBe(2);
  for (const stageId of terminalStopStageIds) expect(prompt.stageIds).not.toContain(stageId);
}, 60_000);

it("records the same Stop as catalog 2 below writer schema 25", async () => {
  const { stop } = await promptAndStop(24);
  expect(stop.schemaVersion).toBeLessThan(25);
  expect(stop.payload.stageCatalogVersion).toBe(2);
  expect(stop.stageIds).toContain("lifecycle_inspection");
  for (const stageId of terminalStopStageIds) expect(stop.stageIds).not.toContain(stageId);
}, 60_000);
