import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { captureRepositorySnapshot, RepositorySnapshotError } from "@lervo/orchestrator";

import { storageFailureRecord } from "../src/terminal-failure-cause.js";

import {
  budgetTerminalStages,
  TERMINAL_HOOK_BUDGET_MS,
  TerminalHookFailure,
} from "../src/terminal-hook-budget.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";

// ADR-1012: a hook's failure keeps its closed reason, and beside it the code of the error under it.
const ports = vi.hoisted(() => ({ prepare: vi.fn(), record: vi.fn() }));
vi.mock("../src/terminal-prompt-context.js", () => ({
  prepareTerminalPromptContext: ports.prepare,
}));
vi.mock("../src/terminal-degraded-context.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-degraded-context.js")>()),
  prepareTerminalBaseContext: async () => [],
}));
vi.mock("../src/knowledge-bootstrap.js", () => ({
  terminalKnowledgeBootstrapNotice: async () => null,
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
  attachTerminalWorkspace: async () => null,
}));

beforeEach(() => {
  vi.resetAllMocks();
  ports.record.mockResolvedValue("evt_observed");
});

const PROMPT = JSON.stringify({
  hook_event_name: "UserPromptSubmit",
  session_id: "session",
  prompt: "private prompt",
});

/** The failure one hook recorded: its closed reason and the cause under it. */
async function recorded(stdin: string, args = ["--provider", "claude", "--contract", "2"]) {
  await runTerminalHookCommand(
    args,
    {
      cwd: "/repository",
      stdout: () => undefined,
      stderr: () => undefined,
      stdin: async () => stdin,
    },
    { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
  );
  expect(ports.record).toHaveBeenCalledTimes(1);
  const { failureReason, failureCause } = ports.record.mock.calls[0]![0];
  return { failureReason, failureCause };
}

const failing = (error: unknown) => {
  ports.prepare.mockRejectedValue(error);
  return recorded(PROMPT);
};

const named = (name: string, message: string, fields: object, options?: ErrorOptions) =>
  Object.assign(new Error(message, options), { name, ...fields });

it("tells two failures of one knowledge stage apart by the code each error carried", async () => {
  const problem = named("WorkstreamProblem", "private/path", { code: "workstream_event_invalid" });
  expect(await failing(problem)).toEqual({
    failureReason: "knowledge_inspection_failed",
    failureCause: { code: "workstream_event_invalid", errorName: "WorkstreamProblem" },
  });
  ports.record.mockClear();
  // `node:sqlite` gives every error one code, so only its result code tells a busy lock (5).
  const busy = named("Error", "database is locked", { code: "ERR_SQLITE_ERROR", errcode: 5 });
  expect(await failing(busy)).toEqual({
    failureReason: "knowledge_inspection_failed",
    failureCause: { code: "ERR_SQLITE_ERROR", errorName: "Error", resultCode: 5 },
  });
});

it("records an error without a code as unknown, and no word of its message", async () => {
  expect(await failing(new TypeError("private/path"))).toEqual({
    failureReason: "knowledge_inspection_failed",
    failureCause: { code: null, errorName: "TypeError" },
  });
  ports.record.mockClear();
  expect(await failing("private words")).toEqual({
    failureReason: "knowledge_inspection_failed",
    failureCause: { code: null },
  });
  ports.record.mockClear();
  const worded = named("private/path name", "x", { code: "a path/with words" });
  expect((await failing(worded)).failureCause).toEqual({ code: null });
});

it("reads the code and the result code from the error under a wrapper", async () => {
  const under = named("Error", "x", { code: "ERR_SQLITE_ERROR", errcode: 26 });
  expect((await failing(new Error("wrapped", { cause: under }))).failureCause).toEqual({
    code: "ERR_SQLITE_ERROR",
    errorName: "Error",
    resultCode: 26,
  });
});

it("keeps the first of several errors, as the reason does", async () => {
  const first = named("Error", "x", { code: "first_failed" });
  expect((await failing(new AggregateError([first, new Error("recovery")]))).failureCause).toEqual({
    code: "first_failed",
    errorName: "Error",
  });
});

it("names no cause where the reason is the whole failure", async () => {
  for (const code of [
    "repository_snapshot_limit_exceeded",
    "repository_snapshot_deadline_exceeded",
  ] as const) {
    expect(await failing(new RepositorySnapshotError("x", undefined, code))).toEqual({
      failureReason: code,
      failureCause: undefined,
    });
    ports.record.mockClear();
  }
  expect(await failing(new TerminalHookFailure("hook_deadline_exceeded"))).toEqual({
    failureReason: "hook_deadline_exceeded",
    failureCause: undefined,
  });
  const late = budgetTerminalStages(
    new DisabledTerminalStageObservation(),
    performance.now() - TERMINAL_HOOK_BUDGET_MS,
  );
  const error = await late.measure("query_projection", async () => 1).catch((thrown) => thrown);
  expect(error).toMatchObject({ code: "hook_deadline_exceeded" });
  expect(error.cause).toBeUndefined();
});

it("tells real snapshot failures of one reason apart by the place each names", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-hook-cause-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root });
  git("init", "--quiet", "-b", "main");
  await writeFile(resolve(root, "a.txt"), "a");
  git("commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", "a");
  const captured = async () => {
    ports.record.mockClear();
    return failing(await captureRepositorySnapshot(root).catch((error: unknown) => error));
  };
  const cause = (code: string) => ({ code, errorName: "RepositorySnapshotError" });
  await chmod(resolve(root, "a.txt"), 0);
  expect(await captured()).toEqual({
    failureReason: "repository_snapshot_failed",
    failureCause: cause("file_unreadable.EACCES"),
  });
  await writeFile(resolve(root, ".git", "refs", "heads", "main"), "garbage");
  expect(await captured()).toEqual({
    failureReason: "repository_snapshot_failed",
    failureCause: cause("git_head_unreadable"),
  });
  await writeFile(resolve(root, ".git", "HEAD"), "garbage");
  expect(await captured()).toEqual({
    failureReason: "repository_snapshot_failed",
    failureCause: cause("git_repository_unreadable"),
  });
});

it("records a shared snapshot code without a place as unknown", async () => {
  expect(await failing(new RepositorySnapshotError("private/path"))).toEqual({
    failureReason: "repository_snapshot_failed",
    failureCause: { code: null, errorName: "RepositorySnapshotError" },
  });
});

it("keeps the inner code where a storage failure's reason does not say it", () => {
  const under = (error: unknown) => storageFailureRecord(error).failureCause;
  expect(
    under(new RepositorySnapshotError("x", undefined, "repository_snapshot_deadline_exceeded")),
  ).toEqual({
    code: "repository_snapshot_deadline_exceeded",
    errorName: "RepositorySnapshotError",
  });
  expect(under(new RepositorySnapshotError("x", { fault: "git_head_changed" }))).toEqual({
    code: "git_head_changed",
    errorName: "RepositorySnapshotError",
  });
  expect(under(new TerminalHookFailure("hook_deadline_exceeded"))).toMatchObject({
    code: "hook_deadline_exceeded",
  });
});

const input = (fields: object) => JSON.stringify({ session_id: "s", ...fields });
const TOOL = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {} };

it.each([
  ["hook_input_empty", ""],
  ["hook_input_not_json", "{private words"],
  ["hook_input_too_large", "x".repeat(256 * 1024 + 1)],
  ["hook_event_unsupported", input({ hook_event_name: "Other" })],
  ["hook_session_invalid", JSON.stringify({ hook_event_name: "Stop" })],
  ["hook_tool_name_invalid", input({ hook_event_name: "PreToolUse", tool_name: "a b" })],
  ["hook_turn_invalid", input({ hook_event_name: "Stop", turn_id: 3 })],
  ["hook_prompt_missing", input({ hook_event_name: "UserPromptSubmit" })],
  ["hook_stop_state_invalid", input({ hook_event_name: "Stop", stop_hook_active: "yes" })],
  ["hook_completion_invalid", input({ hook_event_name: "Stop", last_assistant_message: 3 })],
  ["hook_handler_mismatch", input(TOOL)],
])("tells the refused input %s apart", async (code, stdin) => {
  expect(await recorded(stdin)).toEqual({
    failureReason: "hook_input_invalid",
    failureCause: { code, errorName: "TerminalHookInputError" },
  });
});

it.each([
  ["hook_provider_unsupported", ["--provider", "other", "--contract", "2"]],
  ["hook_contract_unsupported", ["--provider", "claude", "--contract", "9"]],
  ["hook_handler_conflict", ["--provider", "claude", "--contract", "2", "--claim", "--observe"]],
])("tells the refused arguments %s apart", async (code, args) => {
  expect((await recorded(input(TOOL), args)).failureCause).toEqual({
    code,
    errorName: "TerminalHookInputError",
  });
});

it("keeps Node's own code for an argument the hook does not know", async () => {
  expect((await recorded(PROMPT, ["--nope"])).failureCause).toMatchObject({
    code: "ERR_PARSE_ARGS_UNKNOWN_OPTION",
  });
});
