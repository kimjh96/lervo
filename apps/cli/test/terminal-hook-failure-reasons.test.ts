import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { RepositorySnapshotError } from "@lervo/orchestrator";

import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { TERMINAL_HOOK_BUDGET_MS, TerminalHookFailure } from "../src/terminal-hook-budget.js";

const ports = vi.hoisted(() => ({
  prepare: vi.fn(),
  base: vi.fn(),
  record: vi.fn(),
  attach: vi.fn(),
  stop: vi.fn(),
  expectation: vi.fn(),
  cachedBaseTurn: vi.fn(),
}));
vi.mock("../src/terminal-cached-base-turn-record.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-cached-base-turn-record.js")>()),
  recordCachedBaseTurnAtStop: ports.cachedBaseTurn,
}));
vi.mock("../src/terminal-prompt-context.js", () => ({
  prepareTerminalPromptContext: ports.prepare,
}));
vi.mock("../src/terminal-degraded-context.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-degraded-context.js")>()),
  prepareTerminalBaseContext: ports.base,
}));
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<typeof import("@lervo/project-storage")>()),
  openProjectStorage: async () => ({ close: async () => undefined }),
}));
vi.mock("../src/knowledge-bootstrap.js", () => ({
  terminalKnowledgeBootstrapNotice: async () => null,
}));
vi.mock("../src/terminal-activation-state.js", () => ({
  writeTerminalActivationReceipt: async () => undefined,
}));
vi.mock("../src/terminal-instruction-capture.js", () => ({
  countTerminalText: async () => undefined,
}));
vi.mock("../src/terminal-stage-persistence.js", () => ({
  recordTerminalStageObservation: ports.record,
}));
vi.mock("../src/terminal-repository-root.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-repository-root.js")>()),
  resolveTerminalRepositoryRoot: async () => "/repository",
  // No conversation's checkout is there, so a `Stop` has nothing to reconcile.
  enclosingRepositoryRoot: async () => null,
}));
vi.mock("../src/terminal-roots.js", async (original) => {
  const roots = { evidenceRoot: "/repository", executionRoot: "/repository", reason: "checkout" };
  return {
    ...(await original<typeof import("../src/terminal-roots.js")>()),
    resolveTerminalRoots: async () => roots,
    terminalRootsWithin: async () => roots,
  };
});
vi.mock("../src/terminal-workspace-lifecycle.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-workspace-lifecycle.js")>()),
  attachTerminalWorkspace: ports.attach,
}));
vi.mock("../src/terminal-stop-hook.js", () => ({ completeTerminalHookTurn: ports.stop }));
vi.mock("../src/terminal-turn-observation.js", () => ({
  preparedTerminalTurnExpectation: ports.expectation,
  recordPreparedTerminalContext: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  ports.base.mockResolvedValue([
    "AGENTS.md pointer",
    "publication.language=en",
    "Applied owner rule: full clause",
    "Lervo workstream: recorded title (revision 3).",
  ]);
  ports.attach.mockResolvedValue(null);
  ports.record.mockResolvedValue("evt_observed");
  ports.expectation.mockResolvedValue({ observationId: "tobs_expected123" });
});
afterEach(() => vi.useRealTimers());

async function hook(provider: "codex" | "claude", event = "UserPromptSubmit") {
  const output: string[] = [];
  const code = await runTerminalHookCommand(
    ["--provider", provider, "--contract", "2"],
    {
      cwd: "/repository",
      stdout: (value) => output.push(value),
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({ hook_event_name: event, session_id: "session", prompt: "private prompt" }),
    },
    {
      createTerminalStageObservation: () => new DisabledTerminalStageObservation(),
    },
  );
  // ADR-0827: a hook with no answer prints nothing.
  const answer = output.join("");
  return { code, output: answer === "" ? null : JSON.parse(answer) };
}

describe("a served prompt answered before its records (ADR-0636)", () => {
  it("delivers the prepared context early and keeps it when recording fails afterwards", async () => {
    ports.prepare.mockResolvedValue({
      additionalContext: "Prepared context",
      documents: [],
      grounding: { queryProjectionReceipt: { receiptId: "qpr_1" } },
      sourceSnapshotId: "snap",
      preparationQuality: "complete",
      recommendationCount: 0,
      repositoryRevision: "rev",
    });
    // Recording fails after the answer went out.
    const full = Object.assign(new Error("no space for /private/events"), { code: "ENOSPC" });
    ports.record.mockRejectedValue(full);
    const answers: Array<string | Promise<string>> = [];
    const output: string[] = [];
    const said: string[] = [];
    const code = await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2"],
      {
        cwd: "/repository",
        stdout: (value) => output.push(value),
        stderr: (value) => said.push(value),
        stdin: async () =>
          JSON.stringify({
            hook_event_name: "UserPromptSubmit",
            session_id: "s",
            prompt: "fix it",
          }),
        answer: (value) => answers.push(value),
      },
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    );
    expect(code).toBe(0);
    expect(answers).toHaveLength(1);
    expect(JSON.parse(await answers[0]!).hookSpecificOutput.additionalContext).toBe(
      "Prepared context",
    );
    // No second, degraded answer follows the delivered one.
    expect(output).toEqual([]);
    // The failure's own record failed too, so the hook's error output is the only place for it.
    expect(said).toEqual([
      expect.stringMatching(/^hook_failure_not_recorded \(\w+, ENOSPC\): Lervo could not record/u),
    ]);
  });
});

describe("a served Stop (ADR-0636)", () => {
  it.each([
    ["answers a non-worker Stop with nothing once its repository is captured", null, [""]],
    ["lets a worker's Stop decide after its records", "worker", []],
  ] as const)("%s", async (_name, executionKind, early) => {
    ports.expectation.mockResolvedValue({
      observationId: "tobs_expected123",
      workspaceBinding: executionKind === null ? null : { executionKind },
    });
    // The Stop captures the turn's repository, then records; only a non-worker answers at capture.
    ports.stop.mockImplementation(
      async ({
        io,
        onRepositoryCaptured,
      }: {
        io: { stdout: (value: string) => void };
        onRepositoryCaptured?: () => void;
      }) => {
        onRepositoryCaptured?.();
        io.stdout("{}\n");
        return 0;
      },
    );
    const answers: Array<string | Promise<string>> = [];
    await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2"],
      {
        cwd: "/repository",
        stdout: () => undefined,
        stderr: () => undefined,
        stdin: async () => JSON.stringify({ hook_event_name: "Stop", session_id: "s" }),
        answer: (value) => answers.push(value),
      },
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    );
    expect(await Promise.all(answers)).toEqual(early);
    expect(ports.stop).toHaveBeenCalledTimes(1);
  });
});

it("says that a Stop without a prepared context could not record the turn it ended", async () => {
  ports.expectation.mockResolvedValue(null);
  ports.cachedBaseTurn.mockRejectedValue(Object.assign(new Error("full"), { code: "ENOSPC" }));
  const said: string[] = [];
  const output: string[] = [];
  const code = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: "/repository",
      stdout: (value) => output.push(value),
      stderr: (value) => said.push(value),
      stdin: async () => JSON.stringify({ hook_event_name: "Stop", session_id: "s" }),
    },
    { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
  );
  expect({ code, output: output.join("") }).toEqual({ code: 0, output: "" });
  expect(said).toEqual([
    expect.stringMatching(/^cached_base_turn_not_recorded \(ENOSPC\): Lervo could not record/u),
  ]);
});

describe("rejected hook input (ADR-0635)", () => {
  it.each([
    ["unreadable JSON", "{not json"],
    ["a missing session", JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "x" })],
    ["an unknown event", JSON.stringify({ hook_event_name: "Other", session_id: "s" })],
  ])("never blocks the prompt or forces a Stop to continue for %s", async (_name, input) => {
    const stderr: string[] = [];
    const output: string[] = [];
    const code = await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2"],
      {
        cwd: "/repository",
        stdout: (value) => output.push(value),
        stderr: (value) => stderr.push(value),
        stdin: async () => input,
      },
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    );
    expect(code).toBe(0);
    expect(output.join("")).toBe("");
    expect(stderr.join("")).toBe("Lervo terminal integration failed (hook_input_invalid).\n");
    // The failure is still recorded, unattributed.
    expect(ports.record).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "failed", failureReason: "hook_input_invalid" }),
    );
  });

  it("says that a rejected input's failure could not be recorded either", async () => {
    ports.record.mockRejectedValue(Object.assign(new Error("full"), { code: "ENOSPC" }));
    const said: string[] = [];
    await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2"],
      {
        cwd: "/repository",
        stdout: () => undefined,
        stderr: (value) => said.push(value),
        stdin: async () => "{not json",
      },
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    );
    expect(said).toEqual([
      "hook_failure_not_recorded (hook_input_invalid, ENOSPC): Lervo could not record that this hook failed, so its records may miss the failure: full\n",
      "Lervo terminal integration failed (hook_input_invalid).\n",
    ]);
  });

  it("answers an image-only prompt instead of refusing it", async () => {
    ports.prepare.mockResolvedValue({
      additionalContext: "Prepared context",
      documents: [],
      grounding: { queryProjectionReceipt: { receiptId: "qpr_1" } },
      sourceSnapshotId: "snap",
      preparationQuality: "complete",
      recommendationCount: 0,
      repositoryRevision: "rev",
    });
    const output: string[] = [];
    const code = await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2"],
      {
        cwd: "/repository",
        stdout: (value) => output.push(value),
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: "" }),
      },
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    );
    expect(code).toBe(0);
    expect(JSON.parse(output.join("")).hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
  });
});

describe.each(["codex", "claude"] as const)("%s hook failures", (provider) => {
  it.each([
    "repository_snapshot_limit_exceeded",
    "repository_snapshot_deadline_exceeded",
    "git_ignored_paths_unavailable",
    "repository_snapshot_failed",
  ] as const)("keeps base context and records %s without private diagnostics", async (reason) => {
    ports.prepare.mockRejectedValue(
      new RepositorySnapshotError("private/path and stack", undefined, reason),
    );
    const result = await hook(provider);
    expect(result.code).toBe(0);
    const context = result.output.hookSpecificOutput.additionalContext;
    for (const line of await ports.base.mock.results[0]!.value) expect(context).toContain(line);
    expect(context).toContain(`Lervo context degraded (${reason})`);
    expect(context).not.toContain("private/path");
    expect(ports.record).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "failed", failureReason: reason }),
    );
  });

  it("does not compute base context after healthy prompt preparation", async () => {
    ports.prepare.mockResolvedValue({
      additionalContext: "Healthy prepared context",
      grounding: { queryProjectionReceipt: { receiptId: "qpr_prepared" } },
      documents: [],
    });
    const result = await hook(provider);
    expect(result.output.hookSpecificOutput.additionalContext).toBe("Healthy prepared context");
    expect(ports.base).not.toHaveBeenCalled();
  });

  it("names failed knowledge inspection and does not invent snapshot preparation evidence", async () => {
    ports.prepare.mockRejectedValue(new Error("private scan detail"));
    const result = await hook(provider);
    expect(result.output.hookSpecificOutput.additionalContext).toContain(
      "knowledge_inspection_failed",
    );
    expect(ports.record).toHaveBeenCalledTimes(1);
  });

  it("stops a hung preparation within the shared budget", async () => {
    vi.useFakeTimers();
    ports.prepare.mockImplementation(() => new Promise(() => undefined));
    const pending = hook(provider);
    await vi.advanceTimersByTimeAsync((TERMINAL_HOOK_BUDGET_MS * 2) / 3 + 1);
    const result = await pending;
    expect(result.output.hookSpecificOutput.additionalContext).toContain("hook_deadline_exceeded");
  });

  it.each([
    "repository_snapshot_limit_exceeded",
    "knowledge_inspection_failed",
    "event_persistence_failed",
  ] as const)("allows Stop after %s", async (reason) => {
    ports.stop.mockRejectedValue(new TerminalHookFailure(reason));
    const result = await hook(provider, "Stop");
    expect(result).toEqual({ code: 0, output: null });
    expect(ports.record).toHaveBeenCalledWith(
      expect.objectContaining({
        hookEvent: "Stop",
        failureReason: reason,
        observationId: "tobs_expected123",
      }),
    );
  });

  it("records unmatched Stop lookup failure instead of silently losing it", async () => {
    ports.expectation.mockRejectedValue(new Error("private storage detail"));
    expect(await hook(provider, "Stop")).toEqual({ code: 0, output: null });
    expect(ports.record).toHaveBeenCalledWith(
      expect.objectContaining({ failureReason: "lifecycle_inspection_failed" }),
    );
  });
});
