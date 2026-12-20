import { describe, expect, it } from "vitest";

import { describeKnowledgeTurnToolResultsContract } from "../../adapter-contract/test/knowledge-turn-tool-results.contract.js";
import { claudeKnowledge } from "../src/knowledge-reading.js";
import { claudeTurnToolResultReader } from "../src/transcript-tool-results.js";

/** One stretch read whole. */
const claudeTurnToolResults = (lines: readonly string[]) => claudeTurnToolResultReader()(lines);

const line = (value: unknown) => JSON.stringify(value);
const call = (id: string, name: string, input: unknown, extra: Record<string, unknown> = {}) =>
  line({
    type: "assistant",
    timestamp: "2026-12-08T10:00:00.000Z",
    cwd: "/work/repo",
    message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name, input }] },
    ...extra,
  });
const result = (id: string, content: unknown, extra: Record<string, unknown> = {}) =>
  line({
    type: "user",
    timestamp: "2026-12-08T10:00:05.000Z",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, ...extra }] },
  });

const url = "https://github.com/acme/app/pull/7#pullrequestreview-1";
const recorded = [
  line({ type: "user", message: { content: "Review it" } }),
  call("t1", "Bash", { command: "gh pr review 7 --approve" }),
  result("t1", url),
  call("t2", "Bash", { command: "gh pr comment 7 --body ok" }),
  result("t2", "PreToolUse:Bash hook error: Refused by owner rule rule_1", { is_error: true }),
];

describeKnowledgeTurnToolResultsContract("claude", claudeKnowledge, {
  lines: recorded,
  ranTool: "Bash",
  ranOutput: url,
  refusedTool: "Bash",
});

describe("claudeTurnToolResultReader", () => {
  it("pairs each call with its result by ID, with where and when it ran", () => {
    expect(claudeTurnToolResults(recorded)[0]).toEqual({
      toolName: "Bash",
      input: { command: "gh pr review 7 --approve" },
      workingDirectory: "/work/repo",
      output: url,
      ran: true,
      error: false,
      calledAt: "2026-12-08T10:00:00.000Z",
      answeredAt: "2026-12-08T10:00:05.000Z",
    });
  });

  it("joins a result's text parts and reads a failed call as run", () => {
    const [joined] = claudeTurnToolResults([
      call("t1", "Bash", { command: "false" }),
      result(
        "t1",
        [
          { type: "text", text: "Exit code 1" },
          { type: "image", source: {} },
          { type: "text", text: url },
        ],
        { is_error: true },
      ),
    ]);
    expect(joined).toMatchObject({ output: `Exit code 1\n${url}`, ran: true, error: true });
  });

  it("reads Claude Code's refusals as calls that never ran, only when the result is an error", () => {
    const refusals = [
      "PreToolUse:Write hook error: Lervo knowledge v1",
      "The user doesn't want to proceed with this tool use. The tool use was rejected.",
      "Permission to use Bash has been denied.",
    ];
    for (const text of refusals) {
      const [refused] = claudeTurnToolResults([
        call("t1", "Bash", { command: "x" }),
        result("t1", text, { is_error: true }),
      ]);
      expect(refused, text).toMatchObject({ ran: false, error: true });
      const [printed] = claudeTurnToolResults([
        call("t1", "Bash", { command: "x" }),
        result("t1", text),
      ]);
      expect(printed, text).toMatchObject({ ran: true, error: false });
    }
  });

  it("leaves out a subagent's lines, a call with no result, and a result of no known call", () => {
    expect(
      claudeTurnToolResults([
        call("s1", "Bash", { command: "gh pr review 1" }, { isSidechain: true }),
        result("s1", url),
        call("t1", "Bash", { command: "sleep 9" }),
        result("t9", url),
        line({ type: "user", isSidechain: true, message: { content: [] } }),
      ]),
    ).toEqual([]);
  });

  it("reads a call with no timestamp or directory as unknown, never as now or here", () => {
    const [read] = claudeTurnToolResults([
      line({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t1", name: "Read" }] },
      }),
      line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } }),
    ]);
    expect(read).toEqual({
      toolName: "Read",
      input: {},
      workingDirectory: null,
      output: "",
      ran: true,
      error: false,
      calledAt: null,
      answeredAt: null,
    });
  });
});
