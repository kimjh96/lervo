import { describe, expect, it } from "vitest";

import { claudeToolCall } from "../src/hosted-tool-call.js";

describe("Claude Code's tool calls as the core judges them", () => {
  it("names an edit, and whether it stays in the session's own directory", () => {
    const edit = (file_path: string) =>
      claudeToolCall({ name: "Edit", input: { file_path } }, "/work/tree");
    expect(edit("/work/tree/src/a.ts")).toMatchObject({ kind: "edit", inside: true });
    expect(edit("src/a.ts")).toMatchObject({ inside: true });
    expect(edit("/work/tree-2/a.ts")).toMatchObject({ inside: false });
    expect(edit("../other/a.ts")).toMatchObject({ inside: false });
    expect(claudeToolCall({ name: "Write", input: { file_path: "a" } }, undefined)).toMatchObject({
      inside: false,
    });
  });

  it("passes a whole command, and whether it still runs", () => {
    const command = `echo ${"x".repeat(2_000)}; gh pr comment 1 --body y`;
    expect(claudeToolCall({ name: "Bash", input: { command } }, "/w")).toEqual({
      kind: "shell",
      command,
    });
    expect(
      claudeToolCall({ name: "Bash", input: { command, run_in_background: true } }, "/w"),
    ).toMatchObject({ background: true });
  });

  it("keys any other call by its tool and input", () => {
    const read = (file_path: string) =>
      claudeToolCall({ name: "Read", input: { file_path } }, "/w");
    expect(read("a")).toEqual(read("a"));
    expect(read("a")).not.toEqual(read("b"));
  });
});
