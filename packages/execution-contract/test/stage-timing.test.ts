import { describe, expect, it } from "vitest";

import { ExecutionStageRecorder, ExecutionStageTimingError } from "../src/stage-timing.js";

function clock(values: bigint[]): () => bigint {
  let index = 0;
  return () => values[index++]!;
}

describe("execution stage timing", () => {
  it("uses monotonic deltas and aggregates repeated completed stages", async () => {
    const recorder = new ExecutionStageRecorder({
      clock: clock([0n, 2_500_000n, 4_000_000n, 5_250_000n]),
      coldState: "warm",
      budgets: { search: 10 },
    });

    await recorder.measure("search", null, async () => undefined);
    await recorder.measure("search", null, async () => undefined);

    expect(recorder.snapshot()).toEqual([
      {
        stageId: "search",
        parentStageId: null,
        durationMs: 3.75,
        budgetMs: 10,
        outcome: "completed",
        coldState: "warm",
      },
    ]);
  });

  it("retains the most severe outcome without changing a stage parent", async () => {
    const recorder = new ExecutionStageRecorder({
      clock: clock([0n, 1_000_000n, 2_000_000n, 4_000_000n]),
      coldState: "unknown",
    });
    await recorder.measure("total", null, async () => undefined);
    await expect(
      recorder.measure("search", "total", async () => {
        throw new Error("failed");
      }),
    ).rejects.toThrow("failed");

    expect(recorder.snapshot().find((item) => item.stageId === "search")).toMatchObject({
      parentStageId: "total",
      outcome: "failed",
      durationMs: 2,
    });
  });

  it("rejects clock regression, duplicate active stages, and absent parents", () => {
    const regressed = new ExecutionStageRecorder({
      clock: clock([2n, 1n]),
      coldState: "cold",
    });
    const token = regressed.begin("search", null);
    expect(() => regressed.finish(token, "completed")).toThrowError(
      expect.objectContaining<Partial<ExecutionStageTimingError>>({ code: "clock_regressed" }),
    );

    const duplicate = new ExecutionStageRecorder({
      clock: clock([0n]),
      coldState: "cold",
    });
    duplicate.begin("selection", null);
    expect(() => duplicate.begin("selection", null)).toThrowError(
      expect.objectContaining<Partial<ExecutionStageTimingError>>({
        code: "stage_duplicate_active",
      }),
    );

    const absentParent = new ExecutionStageRecorder({
      clock: clock([0n, 1n]),
      coldState: "cold",
    });
    const child = absentParent.begin("search", "total");
    absentParent.finish(child, "completed");
    expect(() => absentParent.snapshot()).toThrowError(
      expect.objectContaining<Partial<ExecutionStageTimingError>>({ code: "stage_tree_invalid" }),
    );
  });

  it("takes a stage's own cold state over the profile's, even after the stage finished", async () => {
    const recorder = new ExecutionStageRecorder({
      clock: clock([0n, 1n, 2n, 3n, 4n, 5n]),
      coldState: "unknown",
    });
    await recorder.measure("total", null, async () => undefined);
    await recorder.measure("repository_snapshot", "total", async () => {
      recorder.observeColdState("repository_snapshot", "warm");
    });
    // A deadline settled the stage; its work reports afterwards.
    await recorder.measure("search", "total", async () => undefined);
    recorder.observeColdState("search", "cold");

    const coldStates = Object.fromEntries(
      recorder.snapshot().map((item) => [item.stageId, item.coldState]),
    );
    expect(coldStates).toEqual({ total: "unknown", repository_snapshot: "warm", search: "cold" });
  });

  it("keeps a stage cold once any of its work started cold, and never lets unknown hide a state", async () => {
    const recorder = new ExecutionStageRecorder({
      clock: clock([0n, 1n, 2n, 3n]),
      coldState: "unknown",
    });
    recorder.observeColdState("search", "warm");
    recorder.observeColdState("search", "unknown");
    await recorder.measure("search", null, async () => undefined);
    expect(recorder.snapshot()[0]?.coldState).toBe("warm");
    recorder.observeColdState("search", "cold");
    recorder.observeColdState("search", "warm");
    await recorder.measure("search", null, async () => undefined);
    expect(recorder.snapshot()[0]?.coldState).toBe("cold");
  });

  it("closes the stages still open inside a finished parent as cancelled at the parent's end", () => {
    const recorder = new ExecutionStageRecorder({
      clock: clock([0n, 1_000_000n, 2_000_000n, 10_000_000n, 12_000_000n]),
      coldState: "warm",
    });
    const total = recorder.begin("total", null);
    const reconciliation = recorder.begin("stop_reconciliation", "total");
    const lease = recorder.begin("reconciliation_lease", "stop_reconciliation");
    // A hook deadline ends the parent while its write still runs.
    recorder.finish(reconciliation, "failed");
    // The write ends later; its observation already ended with its parent's.
    recorder.finish(lease, "completed");
    recorder.finish(total, "completed");

    const stages = Object.fromEntries(recorder.snapshot().map((item) => [item.stageId, item]));
    expect(stages.stop_reconciliation).toMatchObject({ outcome: "failed", durationMs: 9 });
    expect(stages.reconciliation_lease).toMatchObject({
      parentStageId: "stop_reconciliation",
      outcome: "cancelled",
      durationMs: 8,
    });
    expect(stages.total).toMatchObject({ outcome: "completed", durationMs: 12 });
  });

  it("closes a stage that began after its parent ended when an earlier ancestor finishes", async () => {
    const recorder = new ExecutionStageRecorder({
      clock: clock([0n, 1_000_000n, 3_000_000n, 4_000_000n, 9_000_000n]),
      coldState: "warm",
    });
    const total = recorder.begin("total", null);
    await recorder.measure("stop_reconciliation", "total", async () => undefined);
    let failLateWrite: (error: Error) => void = () => undefined;
    const lateWrite = recorder.measure(
      "reconciliation_record",
      "stop_reconciliation",
      () => new Promise<never>((_, reject) => (failLateWrite = reject)),
    );
    recorder.finish(total, "completed");
    failLateWrite(new Error("late write failed"));
    await expect(lateWrite).rejects.toThrow("late write failed");

    expect(
      recorder.snapshot().find((item) => item.stageId === "reconciliation_record"),
    ).toMatchObject({ parentStageId: "stop_reconciliation", outcome: "cancelled", durationMs: 5 });
  });

  it("still refuses a token it never issued", () => {
    const recorder = new ExecutionStageRecorder({ clock: clock([0n, 1n]), coldState: "warm" });
    recorder.finish(recorder.begin("total", null), "completed");
    expect(() => recorder.finish({ tokenId: 1, stageId: "total" }, "completed")).toThrowError(
      expect.objectContaining<Partial<ExecutionStageTimingError>>({ code: "stage_token_invalid" }),
    );
  });
});
