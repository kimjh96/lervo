import { describe, expect, it } from "vitest";

import {
  claudeKnowledge,
  claudeKnowledgeToolCalls,
  claudeModelContexts,
} from "../src/knowledge-reading.js";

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
    // ADR-0704: a push that tells Git to run no hook.
    expect(
      claudeKnowledgeToolCalls("Bash", { command: "git push --no-verify origin HEAD" }, cwd),
    ).toEqual([{ kind: "action", action: "push", hooksSkipped: true }]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "gh pr merge 12 --squash" }, cwd)).toEqual([
      { kind: "action", action: "merge", pullRequest: 12 },
    ]);
    // ADR-0712: the pull request a merge names, by number or URL, past options and their values.
    for (const [command, target] of [
      ["gh pr merge --merge --match-head-commit 1234567 1098", { pullRequest: 1098 }],
      ["gh pr merge -t 42 '#77' --merge", { pullRequest: 77 }],
      ["gh pr merge https://github.com/o/r/pull/1055 --merge", { pullRequest: 1055 }],
      ["gh pr merge feature/branch --merge", {}],
      ["gh pr merge --merge", {}],
      ["gh pr merge 5 -R other/repo", { pullRequest: 5, repository: "other/repo" }],
      ["gh pr merge --repo=o/r 5", { pullRequest: 5, repository: "o/r" }],
      ["gh pr merge 5 --repo github.com/o/r", { pullRequest: 5, repository: "github.com/o/r" }],
    ] as const)
      expect(claudeKnowledgeToolCalls("Bash", { command }, cwd), command).toEqual([
        { kind: "action", action: "merge", ...target },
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

describe("Claude Code model contexts (ADR-0687)", () => {
  it("returns hook context the transcript records as given to the model, and nothing else", () => {
    const lines = [
      JSON.stringify({
        type: "attachment",
        attachment: { type: "hook_additional_context", hookEvent: "PreToolUse", content: ["A"] },
      }),
      JSON.stringify({
        type: "attachment",
        attachment: { type: "hook_additional_context", content: "B" },
      }),
      // A hook's raw stdout is not what the model received.
      JSON.stringify({ type: "attachment", attachment: { type: "hook_success", stdout: "C" } }),
      JSON.stringify({ type: "user", message: '"hook_additional_context" D' }),
      "not json, but mentions hook_additional_context",
      "",
    ];
    expect(claudeModelContexts(lines)).toEqual(["A", "B"]);
  });
});
