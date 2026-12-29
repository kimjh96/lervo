import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeTerminalHookTurn } from "../src/terminal-stop-hook.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { budgetTerminalStages } from "../src/terminal-hook-budget.js";

const ports = vi.hoisted(() => ({
  inspect: vi.fn(),
  checkpoint: vi.fn(),
  pause: vi.fn(),
  record: vi.fn(),
  stages: vi.fn(),
  receipt: vi.fn(),
  capture: vi.fn(),
  launch: vi.fn(),
  answered: vi.fn(),
}));
vi.mock("@lervo/repository-knowledge-runtime", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge-runtime")>()),
  recordKnowledgeProviderAnswer: ports.answered,
}));
vi.mock("../src/terminal-lifecycle-inspection.js", () => ({
  inspectTerminalLifecycle: ports.inspect,
}));
vi.mock("../src/terminal-workspace-lifecycle.js", () => ({
  checkpointTerminalWorkspace: ports.checkpoint,
  pauseTerminalWorkspace: ports.pause,
}));
vi.mock("../src/terminal-turn-observation.js", () => ({
  recordObservedTerminalTurn: ports.record,
}));
vi.mock("../src/terminal-stage-persistence.js", () => ({
  recordTerminalStageObservation: ports.stages,
}));
vi.mock("../src/terminal-activation-state.js", () => ({
  writeTerminalActivationReceipt: ports.receipt,
}));
vi.mock("../src/terminal-instruction-capture.js", () => ({
  settleTerminalAgentTurn: ports.capture,
}));
vi.mock("../src/detached-knowledge-worker.js", () => ({
  launchDetachedKnowledgeWorker: ports.launch,
}));
// No bound worker entry: only the prefetch launch is observable here.
vi.mock("../src/terminal-worker-entry.js", () => ({
  terminalWorkerEntry: async () => null,
}));
vi.mock("@lervo/repository-context", () => ({
  observeHostContextOutcomes: async () => undefined,
  hostOutcomeTask: () => ({}),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("LERVO_TERMINAL_HOOK_RUNTIME", undefined);
  ports.capture.mockResolvedValue({ capturePending: false });
  ports.checkpoint.mockResolvedValue({ eventId: "evt_checkpoint" });
  ports.launch.mockResolvedValue(true);
  ports.answered.mockResolvedValue(false);
  ports.inspect.mockResolvedValue({ status: "current", issues: [], workspace: {} });
  ports.record.mockResolvedValue({
    eventId: "evt_turn",
    changes: { told: [{ checkout: "/repository", paths: [] }], untold: [] },
    referenceCount: 0,
    knowledgeJobQueued: false,
  });
});
afterEach(() => vi.unstubAllEnvs());
function invoke(worker = true) {
  const output: string[] = [];
  const input: Parameters<typeof completeTerminalHookTurn>[0] = {
    root: "/repository",
    provider: "claude" as const,
    contractId: "lervo_terminal_hooks_v2" as const,
    coordinates: {
      runId: "run_private",
      sessionId: "ses_private",
      providerSessionDigest: "sha256:opaque",
      providerTurnDigest: null,
    },
    input: {
      event: "Stop" as const,
      providerSessionId: "private",
      providerTurnId: null,
      stopHookActive: false,
    },
    occurredAt: "2026-10-25T00:00:00.000Z",
    timing: budgetTerminalStages(new DisabledTerminalStageObservation()),
    expectation: {
      observationId: "tobs_expected123",
      providerSessionId: "private",
      provider: "claude" as const,
      contextEventId: "evt_context",
      workstreamId: null,
      revision: null,
      repositoryRevision: "sha256:opaque",
      preparedAt: "2026-10-25T00:00:00.000Z",
      workspaceBinding: worker
        ? {
            executionKind: "worker",
            workspaceId: "wsp_worker",
            workspaceGeneration: 1,
            workspaceRevision: 1,
            assignmentId: "asn_worker",
            leaseGeneration: 1,
            writerSessionId: "writer_worker",
          }
        : null,
    },
    io: {
      cwd: "/repository",
      stdout: (value: string) => output.push(value),
      stderr: () => undefined,
    },
  };
  const pending = completeTerminalHookTurn(input);
  return { pending, output };
}

describe("a turn's answer as evidence about its provider (ADR-1082)", () => {
  it("says at Stop that the provider answered, and when", async () => {
    await invoke(false).pending;
    expect(ports.answered.mock.calls).toEqual([
      [{ provider: "claude", answeredAt: new Date("2026-10-25T00:00:00.000Z") }],
    ]);
  });

  it("ends the turn as before, and records the failure, when the evidence cannot be kept", async () => {
    ports.answered.mockRejectedValue(new Error("database is locked"));
    const { pending } = invoke(false);
    expect(await pending).toBe(0);
    expect(ports.receipt).toHaveBeenCalledWith(
      "/repository",
      expect.objectContaining({ result: "completion_allowed" }),
    );
    expect(ports.stages).toHaveBeenCalledWith(
      expect.objectContaining({ failureReason: "event_persistence_failed" }),
    );
  });
});

describe("Stop failure versus isolation rejection", () => {
  it.each(["checkpoint", "pause"] as const)("blocks a worker after %s failure", async (port) => {
    ports[port].mockRejectedValue(new Error("private internal error"));
    const { pending, output } = invoke();
    expect(await pending).toBe(0);
    expect(JSON.parse(output.join(""))).toMatchObject({ decision: "block" });
    expect(ports.stages).toHaveBeenCalledWith(
      expect.objectContaining({
        failureReason: "event_persistence_failed",
      }),
    );
  });

  it.each([
    ["repository_knowledge_inspection_failed", "knowledge_inspection_failed"],
    ["workstream_state_invalid", "lifecycle_inspection_failed"],
    ["workstream_projection_diverged", "lifecycle_inspection_failed"],
    // ADR-0573: a replica service check is a host lifecycle check, not a knowledge check.
    ["repository_replica_service_inspection_failed", "lifecycle_inspection_failed"],
  ])("preserves worker and non-worker outcomes for %s", async (code, failureReason) => {
    ports.inspect.mockResolvedValue({
      status: "action_required",
      issues: [{ code, command: "lervo workspace inspect --json" }],
      workspace: {},
    });
    for (const worker of [true, false]) {
      const { pending, output } = invoke(worker);
      expect(await pending).toBe(0);
      const answer = output.join("");
      if (worker) {
        expect(JSON.parse(answer)).toEqual({
          decision: "block",
          reason: expect.stringContaining(code),
        });
      } else {
        expect(answer).toBe("");
      }
      expect(ports.stages).toHaveBeenLastCalledWith(expect.objectContaining({ failureReason }));
    }
  });

  // ADR-1012: one reason covers several inspections and errors, so the record names which.
  it.each([
    {
      issue: {
        code: "repository_knowledge_inspection_failed",
        cause: { code: "ENOENT", errorName: "Error" },
      },
      failureCause: {
        code: "ENOENT",
        errorName: "Error",
        inspection: "repository_knowledge_inspection_failed",
      },
    },
    {
      issue: { code: "workstream_projection_diverged" },
      failureCause: { code: null, inspection: "workstream_projection_diverged" },
    },
  ])("names the inspection and the error under it: $issue.code", async (scene) => {
    ports.inspect.mockResolvedValue({
      status: "action_required",
      issues: [
        { code: "writer_lease_lost", command: "lervo workspace inspect --json" },
        { ...scene.issue, command: "lervo workspace inspect --json" },
      ],
      workspace: {},
    });
    await invoke(false).pending;
    expect(ports.stages.mock.lastCall![0]).toMatchObject({ failureCause: scene.failureCause });
  });

  it("records a failed knowledge inspection before a failed lifecycle one", async () => {
    const command = "lervo workspace inspect --json";
    const issues = [
      { code: "workstream_projection_diverged", command },
      { code: "repository_knowledge_inspection_failed", command },
    ];
    for (const order of [issues, [...issues].reverse()]) {
      ports.inspect.mockResolvedValue({ status: "action_required", issues: order, workspace: {} });
      await invoke(false).pending;
      expect(ports.stages.mock.lastCall![0]).toMatchObject({
        failureReason: "knowledge_inspection_failed",
        failureCause: { inspection: "repository_knowledge_inspection_failed" },
      });
    }
  });

  it.each(["checkpoint", "capture"] as const)(
    "names the error under a failed %s, never its words",
    async (port) => {
      ports[port].mockRejectedValue(
        Object.assign(new Error("private words"), { code: "ERR_SQLITE_ERROR", errcode: 5 }),
      );
      await invoke().pending;
      expect(ports.stages.mock.lastCall![0]).toMatchObject({
        failureReason: "event_persistence_failed",
        failureCause: { code: "ERR_SQLITE_ERROR", errorName: "Error", resultCode: 5 },
      });
      expect(JSON.stringify(ports.stages.mock.lastCall![0])).not.toContain("private words");
    },
  );

  it("keeps the first failure when a later step fails too", async () => {
    ports.inspect.mockResolvedValue({
      status: "action_required",
      issues: [{ code: "workstream_state_invalid", command: "lervo workstream current --json" }],
      workspace: {},
    });
    ports.capture.mockRejectedValue(new Error("private capture failure"));
    await invoke(false).pending;
    expect(ports.stages.mock.lastCall![0]).toMatchObject({
      failureReason: "lifecycle_inspection_failed",
      failureCause: { inspection: "workstream_state_invalid" },
    });
  });

  it("still reaches the worker isolation block when capture throws", async () => {
    ports.inspect.mockResolvedValue({
      status: "action_required",
      issues: [{ code: "writer_lease_lost", command: "lervo workspace inspect --json" }],
      workspace: {},
    });
    ports.capture.mockRejectedValue(new Error("private capture failure"));
    const { pending, output } = invoke();
    expect(await pending).toBe(0);
    expect(JSON.parse(output.join(""))).toMatchObject({ decision: "block" });
    expect(ports.stages).toHaveBeenCalledWith(
      expect.objectContaining({
        failureReason: "event_persistence_failed",
      }),
    );
  });

  it.each([true, false])(
    "allows current completion after capture failure (worker=%s)",
    async (worker) => {
      ports.capture.mockRejectedValue(new Error("private capture failure"));
      const { pending, output } = invoke(worker);
      expect(await pending).toBe(0);
      expect(output.join("")).toBe("");
    },
  );

  it("prefetches the next prompt's snapshot and observes knowledge deliveries after Stop", async () => {
    vi.stubEnv("LERVO_TERMINAL_HOOK_RUNTIME", "/runtime.js");
    const { pending } = invoke();
    expect(await pending).toBe(0);
    expect(ports.launch).toHaveBeenCalledTimes(2);
    expect(ports.launch).toHaveBeenCalledWith(
      expect.objectContaining({ entry: "/runtime.js", args: ["prefetch-context"] }),
    );
    // ADR-0687: the transcript is read after the turn, in its own process, never in the hook.
    expect(ports.launch).toHaveBeenCalledWith(
      expect.objectContaining({ entry: "/runtime.js", args: ["observe-knowledge"] }),
    );
  });

  it("starts no detached step from the hook runtime when no runtime is bound", async () => {
    vi.stubEnv("LERVO_TERMINAL_HOOK_RUNTIME", undefined);
    const { pending } = invoke();
    expect(await pending).toBe(0);
    expect(ports.launch).not.toHaveBeenCalledWith(
      expect.objectContaining({ args: ["observe-knowledge"] }),
    );
  });

  it("retains blocking for an observed worker ownership violation", async () => {
    ports.inspect.mockResolvedValue({
      status: "action_required",
      issues: [{ code: "writer_lease_lost", command: "lervo workspace inspect --json" }],
      workspace: {},
    });
    const { pending, output } = invoke();
    expect(await pending).toBe(0);
    expect(JSON.parse(output.join(""))).toMatchObject({
      decision: "block",
      reason: expect.stringContaining("writer_lease_lost"),
    });
  });
});
