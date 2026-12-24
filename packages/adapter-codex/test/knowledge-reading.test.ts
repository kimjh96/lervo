import { describe, expect, it } from "vitest";

import {
  codexKnowledge,
  codexKnowledgeToolCalls,
  codexNamedPaths,
  codexTurnCall,
} from "../src/knowledge-reading.js";

const cwd = "/repo";

describe("Codex knowledge reading (ADR-0687)", () => {
  it("reads a shell command's reads and consequential actions in order, then what it may write", () => {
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
      // ADR-0860: `pnpm test` runs a program whose writes Lervo does not model.
      { kind: "write", paths: ["/repo/pnpm", "/repo/test"], possible: true },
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
    expect(codexKnowledgeToolCalls("Bash", { command: "cat apps/a.ts" }, cwd)).toEqual([
      { kind: "read", paths: ["/repo/apps/a.ts"] },
    ]);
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
    expect(codexKnowledge.answeredCalls).toBeUndefined();
    expect(codexKnowledge.subagentTranscript).toBeUndefined();
  });

  it("shows no file's text through a tool whose output Lervo reads (ADR-0852, section 5)", () => {
    const answered = (toolName: string, input: unknown) => ({
      toolName,
      input,
      workingDirectory: cwd,
      output: "# a",
      ran: true,
      error: false,
      calledAt: null,
      answeredAt: null,
    });
    expect(codexKnowledge.textShown(answered("shell", { command: ["cat", "a.md"] }))).toBe(false);
    expect(codexKnowledge.textShown(answered("apply_patch", { input: "*** Begin Patch" }))).toBe(
      false,
    );
  });
});

describe("where a Codex tool call reaches (ADR-0743)", () => {
  const home = "/Users/noel";

  it("reads a patch's files, and otherwise the working directory alone (ADR-0808)", () => {
    // A shell command's text is not read for paths: only where the call runs.
    expect(codexNamedPaths("Bash", { command: "ls $HOME/orca" }, cwd)).toEqual(["/repo"]);
    expect(codexNamedPaths("Bash", { command: ["bash", "-lc", "cd ~/orca"] }, cwd)).toEqual([
      "/repo",
    ]);
    const patch = ["*** Begin Patch", "*** Add File: /Users/noel/orca/a.md", "+x", "*** End Patch"];
    expect(codexNamedPaths("apply_patch", { command: patch.join("\n") }, cwd)).toEqual([
      "/repo",
      "/Users/noel/orca/a.md",
    ]);
    expect(codexNamedPaths("web_search", { query: "x" }, cwd)).toEqual(["/repo"]);
    expect(codexKnowledge.namedPaths("Bash", { command: "pwd" }, cwd, home)).toEqual(["/repo"]);
  });

  it("reads Codex's own `<shell> -lc <script>` vector as the script, and other words as written", () => {
    const review = [{ kind: "action", action: "review" }];
    expect(
      codexKnowledgeToolCalls("Bash", { command: ["bash", "-lc", "gh pr review 1"] }, cwd),
    ).toEqual(review);
    expect(
      codexKnowledgeToolCalls("Bash", { command: ["zsh", "-c", "gh pr review 1"] }, cwd),
    ).toEqual(review);
    expect(codexKnowledgeToolCalls("Bash", { command: ["gh", "pr", "review", "1"] }, cwd)).toEqual(
      review,
    );
    const actions = (command: readonly string[]) =>
      codexKnowledgeToolCalls("Bash", { command }, cwd).filter((call) => call.kind === "action");
    // A vector of another shape is its words quoted, so a fourth word is no script.
    expect(actions(["bash", "-lc", "gh pr review 1", "x"])).toEqual([]);
    // A word holding a quote or `$` stays one word, never shell text of its own.
    expect(actions(["echo", "it's $(gh pr review 1)"])).toEqual([]);
    // What another program runs is not read.
    expect(actions(["python3", "-c", "x('gh pr review 1')"])).toEqual([]);
  });

  it("gives the turn judgment each call as written, and a patch as its file headers (ADR-0808)", () => {
    const command = [
      "bash",
      "-lc",
      "curl -X POST https://api.github.com/repos/o/r/pulls/7/reviews",
    ];
    expect(codexTurnCall("Bash", { command })).toEqual({
      text: `Bash ${JSON.stringify({ command })}`,
      filesOnly: false,
    });
    const patch = "*** Begin Patch\n*** Add File: a.md\n+secret body\n*** End Patch";
    expect(codexTurnCall("apply_patch", { input: patch })).toEqual({
      text: 'apply_patch ["*** Add File: a.md"]',
      filesOnly: true,
    });
    expect(codexKnowledge.turnCall("web_search", undefined)).toEqual({
      text: "web_search {}",
      filesOnly: false,
    });
  });
});

describe("a call that changes a work record (ADR-0928)", () => {
  it("is read from the shell command alone", () => {
    expect(codexKnowledge.recordsWork("Bash", { command: "lervo work done pli_1" })).toBe(true);
    expect(codexKnowledge.recordsWork("Bash", { command: "lervo work list" })).toBe(false);
    expect(codexKnowledge.recordsWork("Read", { command: "lervo work done pli_1" })).toBe(false);
  });
});
