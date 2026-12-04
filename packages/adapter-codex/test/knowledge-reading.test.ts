import { describe, expect, it } from "vitest";

import { codexKnowledge, codexKnowledgeToolCalls } from "../src/knowledge-reading.js";

const cwd = "/repo";

describe("Codex knowledge reading (ADR-0687)", () => {
  it("reads a shell command's consequential actions in order", () => {
    expect(
      codexKnowledgeToolCalls(
        "Bash",
        { command: "pnpm test && git -C . commit -m x; git push && gh pr merge 9" },
        cwd,
      ),
    ).toEqual([
      { kind: "action", action: "commit" },
      { kind: "action", action: "push" },
      { kind: "action", action: "merge", pullRequest: 9 },
    ]);
    expect(
      codexKnowledgeToolCalls("Bash", { command: ["lervo", "assignment", "claim"] }, cwd),
    ).toEqual([{ kind: "action", action: "claim" }]);
    // ADR-0704: a push that tells Git to run no hook, written as words or as one string.
    expect(
      codexKnowledgeToolCalls("Bash", { command: ["git", "push", "--no-verify"] }, cwd),
    ).toEqual([{ kind: "action", action: "push", hooksSkipped: true }]);
    expect(
      codexKnowledgeToolCalls("Bash", { command: "git -c core.hooksPath=x push origin HEAD" }, cwd),
    ).toEqual([{ kind: "action", action: "push", hooksSkipped: true }]);
    // A shell read is not classified; the call brings only the rules for every action.
    expect(codexKnowledgeToolCalls("Bash", { command: "cat apps/a.ts" }, cwd)).toEqual([]);
  });

  it("reads the files a patch writes from its headers, never its content", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: apps/a.ts",
      "@@",
      "-*** Add File: not/a/header.ts",
      "*** Add File: /repo/docs/new.md",
      "+text",
      "*** Delete File: old.ts",
      "*** Update File: src/x.ts",
      "*** Move to: src/y.ts",
      "*** End Patch",
    ].join("\n");
    expect(codexKnowledgeToolCalls("apply_patch", { command: patch }, cwd)).toEqual([
      {
        kind: "write",
        paths: [
          "/repo/apps/a.ts",
          "/repo/docs/new.md",
          "/repo/old.ts",
          "/repo/src/x.ts",
          "/repo/src/y.ts",
        ],
      },
    ]);
    expect(codexKnowledgeToolCalls("apply_patch", { input: "no headers" }, cwd)).toEqual([]);
    expect(codexKnowledgeToolCalls("mcp__x", { command: "git commit" }, cwd)).toEqual([]);
  });

  it("answers with the PreToolUse output Codex reads, a deny as a decision", () => {
    expect(JSON.parse(codexKnowledge.contextAnswer("rules"))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "rules" },
    });
    expect(JSON.parse(codexKnowledge.denyAnswer("x".repeat(5000)))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "x".repeat(codexKnowledge.contextCharacterLimit),
      },
    });
    // Lervo observes neither Codex's compaction nor what reached its model.
    expect(codexKnowledge.contextResetSources).toBe("each_prompt");
    expect(codexKnowledge.modelContexts).toBeUndefined();
  });
});
