import { describe, expect, it } from "vitest";

import { mergeKnowledgeHandler } from "../src/terminal-knowledge-handler.js";

const command = "lervo terminal hook --provider claude --contract 2 --knowledge";

function preToolUse(content: string): unknown[] {
  return (JSON.parse(content) as { hooks: { PreToolUse: unknown[] } }).hooks.PreToolUse;
}

describe("the knowledge handler in provider settings (ADR-0687)", () => {
  it("adds one group after the user's own, and leaves a current group unchanged", () => {
    const user = { matcher: "Bash", hooks: [{ type: "command", command: "./audit.sh" }] };
    const merged = mergeKnowledgeHandler(
      JSON.stringify({ hooks: { PreToolUse: [user] } }),
      "claude",
      command,
    );
    if (!("content" in merged)) throw new Error("blocked");
    expect(preToolUse(merged.content)).toEqual([
      user,
      {
        matcher: "Read|Grep|Glob|Bash|Edit|Write|MultiEdit|NotebookEdit",
        hooks: [{ type: "command", command, timeout: 10 }],
      },
    ]);
    expect(mergeKnowledgeHandler(merged.content, "claude", command)).toEqual({
      content: merged.content,
    });
  });

  it("replaces an earlier Lervo group and refuses one shared with a user handler", () => {
    const earlier = {
      matcher: "Read",
      hooks: [{ type: "command", command: "node x --provider claude --contract 2 --knowledge" }],
    };
    const merged = mergeKnowledgeHandler(
      JSON.stringify({ hooks: { PreToolUse: [earlier] } }),
      "claude",
      command,
    );
    if (!("content" in merged)) throw new Error("blocked");
    expect(preToolUse(merged.content)).toHaveLength(1);
    expect(JSON.stringify(preToolUse(merged.content))).toContain('"timeout":10');
    const shared = {
      matcher: "Read",
      hooks: [...earlier.hooks, { type: "command", command: "./mine.sh" }],
    };
    expect(
      mergeKnowledgeHandler(JSON.stringify({ hooks: { PreToolUse: [shared] } }), "claude", command),
    ).toEqual({ blocker: "conflicting_lervo_hook" });
  });

  it("adds Codex's group for the shell and patch tools its pre-tool hook sends", () => {
    // Since rollout 2b Codex has a knowledge hook; it runs only in a path its owner trusted.
    const codex = "lervo terminal hook --provider codex --contract 2 --knowledge";
    const merged = mergeKnowledgeHandler("{}\n", "codex", codex);
    if (!("content" in merged)) throw new Error("blocked");
    expect(preToolUse(merged.content)).toEqual([
      { matcher: "Bash|apply_patch", hooks: [{ type: "command", command: codex, timeout: 10 }] },
    ]);
  });
});
