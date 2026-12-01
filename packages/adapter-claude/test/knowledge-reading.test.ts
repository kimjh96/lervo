import { describe, expect, it } from "vitest";

import { claudeKnowledge, claudeKnowledgeToolCalls } from "../src/knowledge-reading.js";

const cwd = "/repo";

describe("Claude Code knowledge reading (ADR-0687)", () => {
  it("reads file tools, searches, and writes from their path fields", () => {
    expect(claudeKnowledgeToolCalls("Read", { file_path: "apps/a.ts" }, cwd)).toEqual([
      { kind: "read", paths: ["/repo/apps/a.ts"] },
    ]);
    expect(claudeKnowledgeToolCalls("Grep", { pattern: "x" }, cwd)).toEqual([
      { kind: "read", paths: ["/repo"] },
    ]);
    expect(claudeKnowledgeToolCalls("Glob", { pattern: "*.ts", path: "/repo/docs" }, cwd)).toEqual([
      { kind: "read", paths: ["/repo/docs"] },
    ]);
    expect(claudeKnowledgeToolCalls("Write", { file_path: "/repo/new.md" }, cwd)).toEqual([
      { kind: "write", paths: ["/repo/new.md"] },
    ]);
    expect(claudeKnowledgeToolCalls("WebFetch", { url: "https://x" }, cwd)).toEqual([]);
    expect(claudeKnowledgeToolCalls("Read", {}, cwd)).toEqual([]);
  });

  it("reads a shell command's reads, writes, and consequential actions in order", () => {
    expect(
      claudeKnowledgeToolCalls(
        "Bash",
        { command: "cd apps && cat a.ts | grep -n foo b.ts > out.txt && git -C . commit -m x" },
        cwd,
      ),
    ).toEqual([
      { kind: "read", paths: ["/repo/apps/a.ts"] },
      { kind: "read", paths: ["/repo/apps/b.ts"] },
      { kind: "action", action: "commit" },
      { kind: "write", paths: ["/repo/apps/out.txt"] },
    ]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "git push origin HEAD" }, cwd)).toEqual([
      { kind: "action", action: "push" },
    ]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "gh pr merge 12 --squash" }, cwd)).toEqual([
      { kind: "action", action: "merge" },
    ]);
    expect(
      claudeKnowledgeToolCalls("Bash", { command: "lervo assignment claim --write" }, cwd),
    ).toEqual([{ kind: "action", action: "claim" }]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "sed -i '' s/a/b/ x.ts" }, cwd)).toEqual([
      { kind: "write", paths: ["/repo/x.ts"] },
    ]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "pnpm test" }, cwd)).toEqual([]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "cat $HOME/x" }, cwd)).toEqual([]);
  });

  it("answers with context or a deny, and empties its delivered set only when context is lost", () => {
    expect(JSON.parse(claudeKnowledge.contextAnswer("rules"))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "rules" },
    });
    expect(JSON.parse(claudeKnowledge.denyAnswer("read these first"))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "read these first",
      },
    });
    expect(claudeKnowledge.contextResetSources).not.toContain("resume");
    expect(claudeKnowledge.contextResetSources).toContain("compact");
  });
});
