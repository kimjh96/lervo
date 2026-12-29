import { describe, expect, it } from "vitest";

import {
  claudeKnowledge,
  claudeKnowledgeToolCalls,
  claudeModelContexts,
  claudeModelReplied,
  claudeNamedPaths,
  claudePromptContexts,
  claudeTurnCall,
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
      { kind: "action", action: "commit", directory: "/repo/apps" },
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
      // ADR-0725: a branch is kept as written, so the hook can read that pull request's head.
      ["gh pr merge feature/branch --merge", { branch: "feature/branch" }],
      ["gh pr merge --merge", {}],
      ["gh pr merge 5 -R other/repo", { pullRequest: 5, repository: "other/repo" }],
      ["gh pr merge --repo=o/r 5", { pullRequest: 5, repository: "o/r" }],
      ["gh pr merge 5 --repo github.com/o/r", { pullRequest: 5, repository: "github.com/o/r" }],
      // ADR-0725: an API call that merges is a merge too; reading a pull request is not.
      ["gh api -X PUT repos/o/r/pulls/9/merge", { pullRequest: 9, repository: "o/r" }],
      ["gh api --method=put /repos/{owner}/{repo}/pulls/9/merge", { pullRequest: 9 }],
      [
        "gh api repos/o/r/pulls/9/merge -f merge_method=merge",
        { pullRequest: 9, repository: "o/r" },
      ],
      [
        "gh api -X PUT https://api.github.com/repos/o/r/pulls/9/merge?merge_method=merge",
        { pullRequest: 9, repository: "o/r" },
      ],
      [
        "gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'",
        { targetUnknown: true },
      ],
      [
        "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'",
        { targetUnknown: true },
      ],
    ] as const)
      expect(claudeKnowledgeToolCalls("Bash", { command }, cwd), command).toEqual([
        { kind: "action", action: "merge", ...target },
      ]);
    for (const command of [
      "gh api repos/o/r/pulls/9/merge",
      "gh api -X GET repos/o/r/pulls/9/merge -f x=1",
      "gh api -X PUT repos/o/r/pulls/9",
      "gh api graphql -f query='{ viewer { login } }'",
    ])
      expect(
        claudeKnowledgeToolCalls("Bash", { command }, cwd).filter((call) => call.kind === "action"),
        command,
      ).toEqual([]);
    expect(
      claudeKnowledgeToolCalls("Bash", { command: "lervo assignment claim --write" }, cwd),
    ).toEqual([{ kind: "action", action: "claim" }]);
    // ADR-0860: a statement Lervo does not read as a plain read may write what it names; the
    // write the command plainly makes follows.
    expect(claudeKnowledgeToolCalls("Bash", { command: "sed -i '' s/a/b/ x.ts" }, cwd)).toEqual([
      { kind: "write", paths: ["/repo/sed", "/repo/s/a/b", "/repo/x.ts"], possible: true },
      { kind: "write", paths: ["/repo/x.ts"] },
    ]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "pnpm test" }, cwd)).toEqual([
      { kind: "write", paths: ["/repo/pnpm", "/repo/test"], possible: true },
    ]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "cat $HOME/x" }, cwd)).toEqual([]);
  });

  it("answers with context or a deny, and empties its delivered set only when context is lost", () => {
    expect(JSON.parse(claudeKnowledge.contextAnswer("rules"))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "rules" },
    });
    // ADR-1075: Claude Code runs one hook after the calls of a reply.
    expect(JSON.parse(claudeKnowledge.batchAnswer!("titles"))).toEqual({
      hookSpecificOutput: { hookEventName: "PostToolBatch", additionalContext: "titles" },
    });
    expect(JSON.parse(claudeKnowledge.denyAnswer("read these first"))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "read these first",
      },
    });
    // ADR-1076: the turn ends after this call, whatever else the answer gives it.
    expect(JSON.parse(claudeKnowledge.pausingAnswer!("", "why"))).toEqual({
      continue: false,
      stopReason: "why",
    });
    const context = claudeKnowledge.contextAnswer("rules");
    expect(JSON.parse(claudeKnowledge.pausingAnswer!(context, "why"))).toEqual({
      ...(JSON.parse(context) as object),
      continue: false,
      stopReason: "why",
    });
    expect(claudeKnowledge.contextResetSources).not.toContain("resume");
    expect(claudeKnowledge.contextResetSources).toContain("compact");
    expect(claudeKnowledge.compactionTakesInstruction).toBe(true);
  });

  it("shows a file's text only through a Read that ran without error (ADR-0852, section 5)", () => {
    const answered = (
      toolName: string,
      input: unknown,
      result: { ran: boolean; error: boolean } = { ran: true, error: false },
    ) => ({
      toolName,
      input,
      workingDirectory: cwd,
      output: "",
      ...result,
      calledAt: null,
      answeredAt: null,
    });
    const read = { file_path: "/repo/a.md" };
    expect(claudeKnowledge.textShown(answered("Read", read))).toBe(true);
    // Too large to read, refused, or a search's names, count, or lines: no text was shown.
    expect(claudeKnowledge.textShown(answered("Read", read, { ran: true, error: true }))).toBe(
      false,
    );
    expect(claudeKnowledge.textShown(answered("Read", read, { ran: false, error: true }))).toBe(
      false,
    );
    for (const outputMode of ["files_with_matches", "count", "content"]) {
      expect(
        claudeKnowledge.textShown(answered("Grep", { pattern: "x", output_mode: outputMode })),
      ).toBe(false);
    }
    expect(claudeKnowledge.textShown(answered("Glob", { pattern: "**/*.md" }))).toBe(false);
    expect(claudeKnowledge.textShown(answered("Bash", { command: "cat a.md" }))).toBe(false);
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

  it("returns the reason a pre-tool hook held a call with, and no other failed result (ADR-0900)", () => {
    const result = (content: unknown, fields: Record<string, unknown> = {}) =>
      JSON.stringify({
        type: "user",
        message: { content: [{ type: "tool_result", is_error: true, content }] },
        toolDenialKind: "permission-rule",
        ...fields,
      });
    const lines = [
      result("PreToolUse:Bash hook error: Read this rule first.\nPreToolUse:Bash hook error: x"),
      // Refused by the person or a permission rule, not by a hook.
      result("The user doesn't want to proceed with this tool use."),
      // A command's own output that repeats a hook's words.
      result("PreToolUse:Bash hook error: printed", { toolDenialKind: undefined }),
      // The denial kind is the record's own field, not one a tool's result happens to carry.
      result("PreToolUse:Bash hook error: nested", {
        toolDenialKind: undefined,
        toolUseResult: { toolDenialKind: "permission-rule" },
      }),
      result("PreToolUse:Bash hook error: said", { type: "assistant" }),
      result([{ type: "text", text: "PreToolUse:Bash hook error: parts" }]),
      JSON.stringify({
        type: "user",
        toolDenialKind: "permission-rule",
        message: {
          content: [
            null,
            { type: "tool_result", content: "PreToolUse:Bash hook error: not an error" },
            { type: "text", is_error: true, content: "PreToolUse:Bash hook error: text" },
          ],
        },
      }),
      JSON.stringify({ type: "user", toolDenialKind: "permission-rule", message: "plain" }),
    ];
    expect(claudeModelContexts(lines)).toEqual([
      "Read this rule first.\nPreToolUse:Bash hook error: x",
    ]);
  });
});

describe("what Claude Code recorded for a prompt (ADR-0931)", () => {
  it("tells the contexts a prompt's hooks gave from every other hook's", () => {
    const context = (hookEvent: string | undefined, content: unknown) =>
      JSON.stringify({
        type: "attachment",
        attachment: { type: "hook_additional_context", hookEvent, content },
      });
    const lines = [
      context("UserPromptSubmit", ["A", 1, "B"]),
      context("UserPromptSubmit", "C"),
      context("SessionStart", ["D"]),
      context("PreToolUse", ["E"]),
      context(undefined, ["F"]),
    ];
    expect(claudePromptContexts(lines)).toEqual(["A", "B", "C"]);
    expect(claudeModelContexts(lines)).toEqual(["A", "B", "C", "D", "E", "F"]);
  });

  it("finds a reply only in a message of the session's own model", () => {
    const replied = (record: unknown) => claudeModelReplied(["", JSON.stringify(record)]);
    expect(replied({ type: "assistant", message: { content: [] } })).toBe(true);
    expect(replied({ type: "assistant", isSidechain: false })).toBe(true);
    expect(replied({ type: "assistant", isSidechain: true })).toBe(false);
    expect(replied({ type: "user", message: { role: "assistant" } })).toBe(false);
    expect(replied(null)).toBe(false);
    expect(claudeModelReplied(['not json, but says "assistant"'])).toBe(false);
  });
});

describe("which Claude Code calls were answered, and where (ADR-0900)", () => {
  it("names each call a user record holds a result for, held or run, and nothing else", () => {
    const record = (content: unknown, type = "user") =>
      JSON.stringify({ type, message: { content } });
    const result = (id: unknown) => ({ type: "tool_result", tool_use_id: id, content: "ran" });
    const lines = [
      record([result("toolu_1"), null, { type: "text", text: "x" }, result("toolu_2")]),
      record([{ ...result("toolu_3"), is_error: true }]),
      record([result(7)]),
      record([result("toolu_4")], "assistant"),
      record([{ type: "tool_use", id: "toolu_5", name: "tool_result" }]),
      record('"tool_result"'),
      '{"tool_result"',
      "null",
    ];
    expect(claudeKnowledge.answeredCalls!(lines)).toEqual(["toolu_1", "toolu_2", "toolu_3"]);
  });

  it("names a subagent's transcript beside its session's, and none for another name", () => {
    const of = claudeKnowledge.subagentTranscript!;
    expect(of("/p/3b1f.jsonl", "a1-b_2")).toBe("/p/3b1f/subagents/agent-a1-b_2.jsonl");
    // A hook inside the subagent may name its own transcript already.
    expect(of("/p/3b1f/subagents/agent-a1.jsonl", "a1")).toBe("/p/3b1f/subagents/agent-a1.jsonl");
    expect(of("/p/3b1f.txt", "a1")).toBeNull();
    expect(of("/p/3b1f.jsonl", "../a1")).toBeNull();
    expect(of("/p/3b1f.jsonl", "")).toBeNull();
  });
});

describe("where a Claude Code tool call reaches (ADR-0743)", () => {
  const home = "/Users/noel";

  it("reads the working directory and each path field, with `~` as the home directory", () => {
    expect(
      claudeNamedPaths("Write", { file_path: "~/orca/a.md", content: "x" }, cwd, home),
    ).toEqual(["/repo", "/Users/noel/orca/a.md"]);
    expect(claudeNamedPaths("Read", { file_path: "docs/a.md" }, cwd, home)).toEqual([
      "/repo",
      "/repo/docs/a.md",
    ]);
    expect(claudeNamedPaths("Grep", { pattern: "x", path: "/Users/noel/orca" }, cwd, home)).toEqual(
      ["/repo", "/Users/noel/orca"],
    );
    // Glob reaches its pattern from its directory.
    expect(claudeNamedPaths("Glob", { pattern: "old/**", path: "/srv" }, cwd, home)).toEqual([
      "/repo",
      "/srv",
      "/srv/old/**",
    ]);
    // Grep's glob reaches from its directory the same way, and braces are each choice.
    for (const glob of ["old/**", "**/old/*", "o*/x"])
      expect(claudeNamedPaths("Grep", { pattern: "x", path: "/repo", glob }, cwd, home)).toEqual([
        "/repo",
        `/repo/${glob}`,
      ]);
    expect(claudeNamedPaths("Grep", { pattern: "x", glob: "{o,}ld/x" }, cwd, home)).toEqual([
      "/repo",
      "/repo/old/x",
      "/repo/ld/x",
    ]);
    expect(claudeNamedPaths("Read", { file_path: "a", glob: "old/**" }, cwd, home)).toEqual([
      "/repo",
      "/repo/a",
    ]);
    expect(claudeNamedPaths("Glob", { pattern: "~/orca/*.md" }, cwd, home)).toEqual([
      "/repo",
      "/Users/noel/orca/*.md",
    ]);
    expect(claudeNamedPaths("NotebookEdit", { notebook_path: "~/n.ipynb" }, cwd, home)).toEqual([
      "/repo",
      "/Users/noel/n.ipynb",
    ]);
    expect(claudeNamedPaths("WebFetch", { url: "https://example.com" }, cwd, home)).toEqual([
      "/repo",
    ]);
    // A shell command's text is not read for paths (ADR-0808): only where the call runs.
    expect(claudeNamedPaths("Bash", { command: "cd ~/orca && ls" }, cwd, home)).toEqual(["/repo"]);
    expect(claudeKnowledge.namedPaths("Bash", { command: "ls" }, cwd, home)).toEqual(["/repo"]);
  });

  it("reads the actions a command's own statements run, and not what another program runs", () => {
    expect(claudeKnowledgeToolCalls("Bash", { command: "gh pr review 1 -a" }, cwd)).toEqual([
      { kind: "action", action: "review" },
    ]);
    expect(
      claudeKnowledgeToolCalls("Bash", { command: "node -e \"x('gh pr review 1')\"" }, cwd).filter(
        (call) => call.kind === "action",
      ),
    ).toEqual([]);
  });

  it("gives the turn judgment each call as written, without the content a file tool writes (ADR-0808)", () => {
    const curl =
      'curl -X POST https://api.github.com/repos/o/r/pulls/7/reviews -d \'{"event":"APPROVE"}\'';
    expect(claudeTurnCall("Bash", { command: curl })).toEqual({
      text: `Bash ${JSON.stringify({ command: curl })}`,
      filesOnly: false,
    });
    expect(claudeTurnCall("Write", { file_path: "/repo/a.md", content: "secret body" })).toEqual({
      text: 'Write {"file_path":"/repo/a.md"}',
      filesOnly: true,
    });
    expect(
      claudeTurnCall("Edit", { file_path: "a.ts", old_string: "x", new_string: "y" }).text,
    ).toBe('Edit {"file_path":"a.ts"}');
    expect(claudeTurnCall("Read", { file_path: "/repo/a.md" })).toEqual({
      text: 'Read {"file_path":"/repo/a.md"}',
      filesOnly: true,
    });
    expect(claudeTurnCall("WebFetch", { url: "https://x" })).toEqual({
      text: 'WebFetch {"url":"https://x"}',
      filesOnly: false,
    });
    expect(claudeKnowledge.turnCall("Glob", { pattern: "*.ts" }).filesOnly).toBe(true);
  });
});

describe("Claude Code shell rewrite (ADR-0717)", () => {
  const rewrite = claudeKnowledge.shellRewrite!;

  it("reads a Bash call's command and timeout, with none for a call in the background", () => {
    expect(rewrite.shellCall("Bash", { command: "pnpm test" })).toEqual({
      command: "pnpm test",
      timeoutMs: 120_000,
    });
    expect(rewrite.shellCall("Bash", { command: "tsc", timeout: 900_000 })).toEqual({
      command: "tsc",
      timeoutMs: 600_000,
    });
    expect(rewrite.shellCall("Bash", { command: "tsc", run_in_background: true })).toEqual({
      command: "tsc",
      timeoutMs: null,
    });
    expect(rewrite.shellCall("Read", { file_path: "a" })).toBeNull();
    expect(rewrite.shellCall("Bash", {})).toBeNull();
  });

  it("runs a replaced command only in the modes Claude Code was seen running it", () => {
    expect(rewrite.permissionRefusal("bypassPermissions")).toBeNull();
    expect(rewrite.permissionRefusal("auto")).toBeNull();
    for (const mode of ["default", "acceptEdits", "plan", "dontAsk"])
      expect(rewrite.permissionRefusal(mode)).toBe(
        `Claude Code refuses the replaced command in permission mode ${mode}`,
      );
    expect(rewrite.permissionRefusal(null)).toBe(
      "Claude Code refuses the replaced command in permission mode unknown",
    );
  });

  it("answers with the whole replaced input and its context, and no permission decision", () => {
    const answer = JSON.parse(
      rewrite.rewriteAnswer(
        { command: "pnpm test", timeout: 300_000, description: "Run tests" },
        "lervo host check-slots acquire --shell-pid $$ --max-wait-seconds 150 && {\npnpm test\n}",
        "why",
        150_000,
      ),
    ) as { hookSpecificOutput: Record<string, unknown> };
    expect(answer).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: {
          command:
            "lervo host check-slots acquire --shell-pid $$ --max-wait-seconds 150 && {\npnpm test\n}",
          timeout: 450_000,
          description: "Run tests",
        },
        additionalContext: "why",
      },
    });
    expect(
      JSON.parse(rewrite.rewriteAnswer({ command: "x" }, "y", null, 0)).hookSpecificOutput,
    ).not.toHaveProperty("additionalContext");
  });

  it("grows the call's timeout by the wait up to Claude Code's limit, and leaves a background call's alone (Bora, pli_8b4df82c 5)", () => {
    const updated = (input: Record<string, unknown>, waitMs: number) =>
      (
        JSON.parse(rewrite.rewriteAnswer(input, "y", null, waitMs)) as {
          hookSpecificOutput: { updatedInput: Record<string, unknown> };
        }
      ).hookSpecificOutput.updatedInput;
    expect(updated({ command: "x" }, 60_000).timeout).toBe(180_000);
    expect(updated({ command: "x", timeout: 500_000 }, 250_000).timeout).toBe(600_000);
    expect(updated({ command: "x", run_in_background: true }, 1_800_000)).toEqual({
      command: "y",
      run_in_background: true,
    });
  });
});

describe("a prompt Claude Code wrote itself (ADR-1112)", () => {
  // As its `UserPromptSubmit` hook got one from 2.1.358 on 2026-12-29.
  const notice =
    '<task-notification>\n<task-id>b6dsi18su</task-id>\n<status>completed</status>\n<summary>Background command "sleep" completed (exit code 0)</summary>\n</task-notification>';

  it("is one that holds nothing but notices of ended tasks", () => {
    expect(claudeKnowledge.providerNotice?.(notice)).toBe(true);
    expect(claudeKnowledge.providerNotice?.(`${notice}\n${notice}\n`)).toBe(true);
  });

  it("is none with words before, between, or after them, or without its end", () => {
    for (const prompt of [
      `Look: ${notice}`,
      `${notice}\nand go on\n${notice}`,
      `${notice} Go on.`,
      "<task-notification>\n<status>completed</status>",
      "What does <task-notification> mean?",
      "",
    ])
      expect(claudeKnowledge.providerNotice?.(prompt), prompt).toBe(false);
  });
});

describe("the process a hook runs in (ADR-1099)", () => {
  it("is the number Claude Code gives its hooks, and none when it gives no number", () => {
    const processOf = (value?: string) => claudeKnowledge.sessionProcess?.({ CLAUDE_PID: value });
    expect(processOf("51919")).toBe("51919");
    expect(processOf(undefined)).toBeNull();
    expect(processOf("")).toBeNull();
    expect(processOf("12a")).toBeNull();
  });
});
