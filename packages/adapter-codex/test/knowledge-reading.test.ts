import { describe, expect, it } from "vitest";

import {
  codexKnowledge,
  codexKnowledgeToolCalls,
  codexNamedPaths,
} from "../src/knowledge-reading.js";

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

describe("where a Codex tool call reaches (ADR-0743)", () => {
  const home = "/Users/noel";

  it("reads a shell command's paths, a patch's files, and otherwise the working directory", () => {
    expect(codexNamedPaths("Bash", { command: "ls $HOME/orca" }, cwd, home)).toEqual([
      "/repo",
      "/Users/noel/orca",
    ]);
    // A command array is read as its words quoted, so `bash -lc`'s script is one word, read as a
    // relative path too, and as the statements it runs, which reach a home path.
    expect(codexNamedPaths("Bash", { command: ["bash", "-lc", "cd ~/orca"] }, cwd, home)).toEqual([
      "/repo",
      "/repo/cd ~/orca",
      "/Users/noel/orca",
    ]);
    const patch = ["*** Begin Patch", "*** Add File: /Users/noel/orca/a.md", "+x", "*** End Patch"];
    expect(codexNamedPaths("apply_patch", { command: patch.join("\n") }, cwd, home)).toEqual([
      "/repo",
      "/Users/noel/orca/a.md",
    ]);
    expect(codexNamedPaths("web_search", { query: "x" }, cwd, home)).toEqual(["/repo"]);
    expect(codexKnowledge.namedPaths("Bash", { command: "pwd" }, cwd, home)).toEqual(["/repo"]);
  });

  it("reads an argument vector's words as written, and the code it cannot read that names GitHub", () => {
    const review = [{ kind: "action", action: "review", githubPost: true }];
    expect(
      codexKnowledgeToolCalls("Bash", { command: ["bash", "-lc", "gh pr review 1"] }, cwd),
    ).toEqual(review);
    expect(
      codexKnowledgeToolCalls("Bash", { command: ["sh", "-c", "eval 'gh pr review 1'"] }, cwd),
    ).toEqual(review);
    // A word holding a quote or `$` stays one word, never shell text of its own.
    expect(
      codexKnowledgeToolCalls("Bash", { command: ["echo", "it's $(gh pr review 1)"] }, cwd),
    ).toEqual([]);
    expect(
      codexKnowledge.githubUnread("Bash", { command: ["python3", "-c", "x('gh pr review 1')"] }),
    ).toBe("python3\n-c\nx('gh pr review 1')");
    expect(codexKnowledge.githubUnread("Bash", { command: ["gh", "pr", "view"] })).toBeNull();
    expect(codexKnowledge.githubUnread("web_search", { query: "gh" })).toBeNull();
  });

  it("reads a Bash call that only reads GitHub as one, from a string or a vector (ADR-0761)", () => {
    const vector = ["gh", "api", "repos/o/r/issues/7/comments", "--jq", ".[].html_url"];
    expect(codexKnowledge.githubReadsOnly("Bash", { command: vector })).toBe(true);
    expect(codexKnowledge.githubReadsOnly("Bash", { command: "gh pr view 7" })).toBe(true);
    expect(codexKnowledge.githubReadsOnly("Bash", { command: ["bash", "./post.sh"] })).toBe(false);
    expect(codexKnowledge.githubReadsOnly("apply_patch", { input: "gh pr view" })).toBe(false);
  });
});
