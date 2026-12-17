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
