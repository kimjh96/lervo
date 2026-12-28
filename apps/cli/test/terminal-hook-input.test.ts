import { expect, it } from "vitest";

import { parseTerminalHookIngress, parseTerminalHookInput } from "../src/terminal-hook-input.js";

const prompt = (text: unknown) =>
  JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: text });

it("accepts a prompt with no text, as an image-only message sends (ADR-0635)", () => {
  expect(parseTerminalHookInput(prompt("")).prompt).toBe("");
  expect(parseTerminalHookInput(prompt("  \n")).prompt).toBe("  \n");
});

it("cuts a long prompt to the bound instead of refusing it, never inside a surrogate pair", () => {
  expect(parseTerminalHookInput(prompt("a".repeat(70_000))).prompt).toHaveLength(64 * 1024);
  // The 65,536th code unit would be the first half of an emoji; the cut drops it.
  const text = `${"a".repeat(64 * 1024 - 1)}😀tail`;
  const cut = parseTerminalHookInput(prompt(text)).prompt!;
  expect(cut).toHaveLength(64 * 1024 - 1);
  expect(cut.endsWith("a")).toBe(true);
});

it("still refuses a prompt hook with no prompt field", () => {
  expect(() =>
    parseTerminalHookInput(
      JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s" }),
    ),
  ).toThrow("The prompt is missing.");
});

it("reads a PreCompact as its own event, with its trigger and transcript (ADR-0726)", () => {
  const input = (trigger: unknown) =>
    parseTerminalHookIngress(
      JSON.stringify({
        hook_event_name: "PreCompact",
        session_id: "s",
        trigger,
        transcript_path: "/home/a/.claude/projects/r/s.jsonl",
      }),
    );
  expect(input("manual")).toEqual({
    event: "PreCompact",
    providerSessionId: "s",
    trigger: "manual",
    transcriptPath: "/home/a/.claude/projects/r/s.jsonl",
  });
  expect(input(undefined)).toMatchObject({ event: "PreCompact", trigger: "auto" });
  // The prompt and Stop parser never takes it.
  expect(() =>
    parseTerminalHookInput(JSON.stringify({ hook_event_name: "PreCompact", session_id: "s" })),
  ).toThrow("Unsupported provider hook event.");
});

// Bora on #1714: a subagent's tool call carries the main session's id and the subagent's own.
it("reads which subagent made a tool call, and none for the session's own agent", () => {
  const call = (fields: Record<string, unknown>) =>
    parseTerminalHookIngress(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "s",
        tool_name: "Bash",
        tool_input: { command: "git status" },
        ...fields,
      }),
    );
  expect(call({ agent_id: "a1b2", agent_type: "Explore" })).toMatchObject({
    providerSessionId: "s",
    subagentId: "a1b2",
  });
  expect(call({})).not.toHaveProperty("subagentId");
  // A session started as a named agent has a type and no id: its calls are its own agent's.
  expect(call({ agent_type: "reviewer" })).not.toHaveProperty("subagentId");
  expect(call({ agent_id: "" })).not.toHaveProperty("subagentId");
  expect(call({ agent_id: 7 })).not.toHaveProperty("subagentId");
});

it("reads which subagent a start or a compaction runs in (ADR-0941)", () => {
  for (const event of [
    { hook_event_name: "SessionStart", source: "compact" },
    { hook_event_name: "PreCompact", trigger: "auto" },
  ]) {
    const of = (fields: Record<string, unknown>) =>
      parseTerminalHookIngress(JSON.stringify({ session_id: "s", ...event, ...fields }));
    expect(of({ agent_id: "a1b2" })).toMatchObject({ subagentId: "a1b2" });
    expect(of({})).not.toHaveProperty("subagentId");
    expect(of({ agent_id: "" })).not.toHaveProperty("subagentId");
  }
});

// Bora on 054859fbb (pli_1e12c735): Codex 0.174.0's hook input, as one `codex exec` run gave it on
// 2026-12-18. The main thread's calls, spawning and waiting on an agent included, carry no
// agent_id; the spawned agent's call carries its own with the main session's id.
it("reads Codex's spawned agent as the subagent and its main thread as the agent's own", () => {
  const codex = (fields: Record<string, unknown>) =>
    parseTerminalHookIngress(
      JSON.stringify({
        session_id: "01a28513-f3d6-7153-b4a6-fd371e2c21dd",
        turn_id: "01a28513-f9d1-7fc2-bdde-f235bed35b2b",
        transcript_path: "/tmp/codex/rollout-01a28513-f3d6-7153-b4a6-fd371e2c21dd.jsonl",
        cwd: "/tmp/codex-project",
        hook_event_name: "PreToolUse",
        model: "gpt-6-luna",
        permission_mode: "bypassPermissions",
        ...fields,
      }),
    );
  const main = [
    { tool_name: "Bash", tool_input: { command: "echo main-call" }, tool_use_id: "exec-37e1b9e4" },
    {
      tool_name: "collaborationspawn_agent",
      tool_input: { task_name: "sub_call", fork_turns: "all", message: "..." },
      tool_use_id: "call_a41cb7dc",
    },
    {
      tool_name: "collaborationwait_agent",
      tool_input: { timeout_ms: 3600000 },
      tool_use_id: "call_e3cd2aa9",
    },
  ];
  for (const call of main) expect(codex(call)).not.toHaveProperty("subagentId");
  expect(
    codex({
      turn_id: "01a28514-0aa9-7210-bad2-f98e5d21c7b7",
      agent_id: "01a28514-0a6a-78c3-a185-d126aae57437",
      agent_type: "default",
      transcript_path: "/tmp/codex/rollout-01a28514-0a6a-78c3-a185-d126aae57437.jsonl",
      tool_name: "Bash",
      tool_input: { command: "echo sub-call" },
      tool_use_id: "exec-02fe1763",
    }),
  ).toMatchObject({
    providerSessionId: "01a28513-f3d6-7153-b4a6-fd371e2c21dd",
    subagentId: "01a28514-0a6a-78c3-a185-d126aae57437",
  });
});

it("reads a batch of tool calls whatever the size of its results (ADR-1075)", () => {
  const batch = {
    hook_event_name: "PostToolBatch",
    session_id: "s",
    cwd: "/repo",
    tool_calls: [{ tool_name: "Read", tool_response: "x".repeat(300 * 1024) }],
  };
  expect(parseTerminalHookIngress(JSON.stringify(batch))).toEqual({
    event: "PostToolBatch",
    providerSessionId: "s",
    workingDirectory: "/repo",
  });
  expect(() =>
    parseTerminalHookIngress(JSON.stringify({ ...batch, hook_event_name: "PreToolUse" })),
  ).toThrow("exceeds the bounded input limit");
});
