import { describe, expect, it } from "vitest";

import { describeKnowledgeTurnToolResultsContract } from "../../adapter-contract/test/knowledge-turn-tool-results.contract.js";
import { codexKnowledge } from "../src/knowledge-reading.js";
import { codexTurnToolResultReader } from "../src/transcript-tool-results.js";

/** One stretch read whole. */
const codexTurnToolResults = (lines: readonly string[]) => codexTurnToolResultReader()(lines);

// Lines in the shape Codex 0.163.0 and 0.174.0 rollouts record them.
const line = (value: unknown) => JSON.stringify(value);
const context = (cwd: string) =>
  line({ timestamp: "2026-12-08T10:00:00.000Z", type: "turn_context", payload: { cwd } });
const call = (id: string, name: string, args: unknown) =>
  line({
    timestamp: "2026-12-08T10:00:01.000Z",
    type: "response_item",
    payload: {
      type: "function_call",
      status: "completed",
      name,
      arguments: JSON.stringify(args),
      call_id: id,
    },
  });
const custom = (id: string, name: string, input: string) =>
  line({
    timestamp: "2026-12-08T10:00:01.000Z",
    type: "response_item",
    payload: { type: "custom_tool_call", status: "completed", call_id: id, name, input },
  });
const output = (id: string, value: unknown, type = "function_call_output") =>
  line({
    timestamp: "2026-12-08T10:00:05.000Z",
    type: "response_item",
    payload: { type, call_id: id, output: value },
  });
const item = (value: Record<string, unknown>, thread = "thread-1") =>
  line({
    timestamp: "2026-12-08T10:00:04.000Z",
    type: "event_msg",
    payload: {
      type: "item_completed",
      thread_id: thread,
      turn_id: "turn-1",
      item: value,
      started_at_ms: Date.parse("2026-12-08T10:00:02.000Z"),
      completed_at_ms: Date.parse("2026-12-08T10:00:03.000Z"),
    },
  });

const url = "https://github.com/acme/app/pull/7#pullrequestreview-1";
const ran = (text: string) =>
  `Chunk ID: 87b4db\nWall time: 0.4 seconds\nProcess exited with code 0\nOriginal token count: 9\nOutput:\n${text}\n`;
const recorded = [
  context("/work/repo"),
  item({ type: "UserMessage", id: "u1", content: [{ type: "text", text: "Review it" }] }),
  call("c1", "exec_command", { cmd: "gh pr review 7 --approve" }),
  item({
    type: "CommandExecution",
    id: "c1",
    command: ["/bin/zsh", "-lc", "gh pr review 7 --approve"],
    cwd: "file:///work/repo",
    aggregated_output: `${url}\n`,
    exit_code: 0,
    status: "completed",
  }),
  output("c1", ran(url)),
  call("c2", "exec_command", { cmd: "gh pr comment 7 --body ok" }),
  output("c2", "Command blocked by PreToolUse hook: Refused by owner rule rule_1"),
];

describeKnowledgeTurnToolResultsContract("codex", codexKnowledge, {
  lines: recorded,
  ranTool: "Bash",
  ranOutput: url,
  refusedTool: "Bash",
});

describe("codexTurnToolResultReader", () => {
  it("pairs a direct call with its output by call ID, read as the hook reads it", () => {
    const results = codexTurnToolResults(recorded);
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      toolName: "Bash",
      input: { command: "gh pr review 7 --approve" },
      workingDirectory: "/work/repo",
      output: ran(url),
      ran: true,
      error: null,
      calledAt: "2026-12-08T10:00:01.000Z",
      answeredAt: "2026-12-08T10:00:05.000Z",
    });
    expect(codexKnowledge.toolCalls("Bash", results[0]!.input, "/work/repo")).toEqual([
      { kind: "action", action: "review" },
    ]);
  });

  it("reads a direct call's directory from its workdir, else the turn's", () => {
    const [relative, absolute, none] = codexTurnToolResults([
      context("/work/repo"),
      call("c1", "exec_command", { cmd: "ls", workdir: "sub" }),
      output("c1", ran("a")),
      call("c2", "shell", { command: ["ls"], workdir: "/elsewhere" }),
      output("c2", ran("b")),
    ]).concat(codexTurnToolResults([call("c3", "exec_command", { cmd: "ls" }), output("c3", "")]));
    expect(relative!.workingDirectory).toBe("/work/repo/sub");
    expect(absolute).toMatchObject({ input: { command: ["ls"] }, workingDirectory: "/elsewhere" });
    expect(none!.workingDirectory).toBeNull();
  });

  it("reads a code-mode script's commands and patches from their completed items", () => {
    const results = codexTurnToolResults([
      context("/work/repo"),
      custom("x1", "exec", 'text(await tools.exec_command({cmd:"gh pr review 7 --approve"}))'),
      item({
        type: "CommandExecution",
        id: "exec-1",
        command: ["/bin/zsh", "-lc", "gh pr review 7 --approve"],
        cwd: "file:///work/repo",
        aggregated_output: `${url}\n`,
        status: "completed",
      }),
      item({
        type: "FileChange",
        id: "exec-2",
        changes: {
          "/work/repo/x.sh": { type: "add", content: "gh pr review 7\n" },
          "/work/repo/a.md": {
            type: "update",
            unified_diff: "@@ -1 +1 @@\n-a\n+b",
            move_path: "/work/repo/b.md",
          },
          "/work/repo/c.md": { type: "delete", content: "gone" },
        },
        status: "completed",
        stdout: "Success.",
        stderr: "",
      }),
      item({ type: "CommandExecution", id: "exec-3", command: "true", status: "declined" }),
      item({ type: "CommandExecution", id: "exec-4", command: "false", status: "failed" }),
      output(
        "x1",
        [{ type: "input_text", text: `Script completed\n${url}` }],
        "custom_tool_call_output",
      ),
    ]);
    expect(results.map(({ toolName, ran: done, error }) => [toolName, done, error])).toEqual([
      ["Bash", true, false],
      ["apply_patch", true, false],
      ["Bash", false, true],
      ["Bash", true, true],
    ]);
    expect(results[0]).toMatchObject({
      workingDirectory: "/work/repo",
      output: `${url}\n`,
      calledAt: "2026-12-08T10:00:02.000Z",
      answeredAt: "2026-12-08T10:00:03.000Z",
    });
    expect(codexKnowledge.toolCalls("Bash", results[0]!.input, "/work/repo")).toEqual([
      { kind: "action", action: "review" },
    ]);
    expect(results[1]!.output).toBe("Success.");
    expect(codexKnowledge.toolCalls("apply_patch", results[1]!.input, "/work/repo")).toEqual([
      {
        kind: "write",
        paths: ["/work/repo/x.sh", "/work/repo/a.md", "/work/repo/b.md", "/work/repo/c.md"],
      },
    ]);
  });

  it("reads a direct patch, and not another thread's items, a tool the hook does not read, or a call with no output", () => {
    const results = codexTurnToolResults([
      item({ type: "UserMessage", id: "u1" }),
      custom(
        "p1",
        "apply_patch",
        "*** Begin Patch\n*** Add File: /work/x.sh\n+gh pr review 7\n*** End Patch",
      ),
      item({ type: "FileChange", id: "p1", changes: {}, status: "completed" }),
      output("p1", "Success.", "custom_tool_call_output"),
      item(
        { type: "CommandExecution", id: "exec-9", command: "gh pr review 8", status: "completed" },
        "thread-2",
      ),
      call("s1", "sleep", { duration_ms: 1 }),
      output("s1", "Sleep completed."),
      call("c9", "exec_command", { cmd: "gh pr review 9" }),
    ]);
    expect(results).toEqual([
      expect.objectContaining({
        toolName: "apply_patch",
        input: {
          command: "*** Begin Patch\n*** Add File: /work/x.sh\n+gh pr review 7\n*** End Patch",
        },
        output: "Success.",
        ran: true,
      }),
    ]);
  });

  it("reads a direct call once, whether its item comes before or after its output", () => {
    const direct = call("c1", "exec_command", { cmd: "gh pr review 7 --approve" });
    const completed = item({
      type: "CommandExecution",
      id: "c1",
      command: "gh pr review 7 --approve",
      status: "completed",
    });
    for (const lines of [
      [direct, completed, output("c1", ran(url))],
      [direct, output("c1", ran(url)), completed],
    ])
      expect(codexTurnToolResults(lines).map((result) => result.output)).toEqual([ran(url)]);
  });

  it("reads a call the user's hook refused as not run, and one that ran and failed as run", () => {
    const results = codexTurnToolResults([
      call("c1", "exec_command", { cmd: "false" }),
      output(
        "c1",
        "Chunk ID: 1\nProcess exited with code 1\nOutput:\nCommand blocked by PreToolUse hook: x",
      ),
      custom("p1", "apply_patch", "*** Begin Patch\n*** End Patch"),
      output("p1", "Tool call blocked by PreToolUse hook: no", "custom_tool_call_output"),
      call("c2", "exec_command", { cmd: "printf ' Command blocked by PreToolUse hook: x'" }),
      output("c2", " Command blocked by PreToolUse hook: x"),
    ]);
    expect(results.map((result) => result.ran)).toEqual([true, false, true]);
  });

  it("reads a result given in parts as their text, one part to a line", () => {
    const [result] = codexTurnToolResults([
      custom("p1", "apply_patch", "*** Begin Patch\n*** End Patch"),
      output(
        "p1",
        [{ type: "input_text", text: "Success." }, { type: "image" }, { text: url }],
        "custom_tool_call_output",
      ),
    ]);
    expect(result!.output).toBe(`Success.\n${url}`);
  });
});
