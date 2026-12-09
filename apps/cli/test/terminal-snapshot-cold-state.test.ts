import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { rememberRepositorySnapshotCaches } from "@lervo/orchestrator";
import { validateSchema } from "@lervo/schemas";
import { afterEach, expect, it } from "vitest";

import { budgetTerminalStages } from "../src/terminal-hook-budget.js";
import { measureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";
import { TerminalStageObservation } from "../src/terminal-stage-observation.js";

const roots: string[] = [];
afterEach(async () => {
  rememberRepositorySnapshotCaches(8);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** One hook's observation of its `repository_snapshot` stage, as the event records it. */
async function observedSnapshotStage(root: string) {
  const timing = budgetTerminalStages(new TerminalStageObservation(`sha256:${"c".repeat(64)}`));
  await measureTerminalRepositorySnapshot(root, timing);
  const observed = timing.finalize("tobs_coldstate1234", "UserPromptSubmit", "completed");
  expect(validateSchema("executionStagesObservedEventPayload", observed?.payload).valid).toBe(true);
  return {
    stage: observed?.payload.stages.find((item) => item.stageId === "repository_snapshot"),
    total: observed?.payload.stages.find((item) => item.stageId === "total"),
  };
}

it("records a hook's repository snapshot as cold on an empty cache and warm once it is reused", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-cold-state-"));
  roots.push(root);
  await writeFile(resolve(root, "a.txt"), "alpha\n");
  // Each hook process starts with nothing in memory, so only the checkout's cache file warms it.
  rememberRepositorySnapshotCaches(0);

  const first = await observedSnapshotStage(root);
  expect(first.stage).toMatchObject({ outcome: "completed", coldState: "cold" });
  const second = await observedSnapshotStage(root);
  expect(second.stage).toMatchObject({ outcome: "completed", coldState: "warm" });
  // Only the stage that saw the cache says so; the hook as a whole stays as its profile declares.
  expect(second.total?.coldState).toBe("unknown");
});
