import { describe, expect, it } from "vitest";

import {
  claudeKnowledge,
  claudeKnowledgeToolCalls,
  claudeModelContexts,
  claudeNamedPaths,
  claudeTurnPromptContexts,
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
      expect(claudeKnowledgeToolCalls("Bash", { command }, cwd), command).toEqual([]);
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

  it("returns only the context given with a prompt or at a session's start (ADR-0798)", () => {
    const given = (hookEvent: string | undefined, content: string | string[]) =>
      JSON.stringify({
        type: "attachment",
        attachment: { type: "hook_additional_context", hookEvent, content },
      });
    const lines = [
      given("SessionStart", "Restored work"),
      given("UserPromptSubmit", ["Rules", "Lervo work: 2 are yours"]),
      given("PreToolUse", "Rule for the call"),
      given("PostToolUse", "After the call"),
      given(undefined, "Unnamed"),
    ];
    expect(claudeTurnPromptContexts(lines)).toEqual([
      "Restored work",
      "Rules",
      "Lervo work: 2 are yours",
    ]);
    expect(claudeKnowledge.turnPromptContexts).toBe(claudeTurnPromptContexts);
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
    expect(claudeNamedPaths("Bash", { command: "cd ~/orca && ls" }, cwd, home)).toEqual([
      "/Users/noel/orca",
    ]);
    expect(claudeKnowledge.namedPaths("Bash", { command: "ls" }, cwd, home)).toEqual(["/repo"]);
  });

  it("reads actions every statement runs, and the code it cannot read that names GitHub", () => {
    expect(claudeKnowledgeToolCalls("Bash", { command: "bash -lc 'gh pr review 1'" }, cwd)).toEqual(
      [{ kind: "action", action: "review", githubPost: true }],
    );
    expect(
      claudeKnowledge.githubUnread("Bash", { command: "node -e \"x('gh pr review 1')\"" }),
    ).toBe("node\n-e\nx('gh pr review 1')");
    expect(claudeKnowledge.githubUnread("Bash", { command: "gh pr view 1" })).toBeNull();
    expect(claudeKnowledge.githubUnread("Write", { file_path: "gh", content: "gh" })).toBeNull();
  });

  it("reads a Bash call that only reads GitHub as one, and nothing else (ADR-0761)", () => {
    const read = { command: "gh pr view 7 --json comments --jq '.comments[-1].url'" };
    expect(claudeKnowledge.githubReadsOnly("Bash", read)).toBe(true);
    expect(claudeKnowledge.githubReadsOnly("Bash", { command: "bash ./post.sh" })).toBe(false);
    expect(claudeKnowledge.githubReadsOnly("Bash", {})).toBe(false);
    expect(
      claudeKnowledge.githubReadsOnly("Write", { file_path: "x", content: "gh pr view" }),
    ).toBe(false);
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

describe("the files a Claude Code call surely writes (ADR-0761)", () => {
  it("reads a file tool's text and a shell command's writes", () => {
    const file = (name: string, content: string | null) => [{ name, path: true, content }];
    expect(
      claudeKnowledge.writtenFiles("Write", { file_path: "/repo/r.sh", content: "gh pr review" }),
    ).toEqual(file("r.sh", "gh pr review"));
    expect(
      claudeKnowledge.writtenFiles("Edit", {
        file_path: "/repo/r.sh",
        old_string: "a",
        new_string: "b",
      }),
    ).toEqual(file("r.sh", "b"));
    expect(
      claudeKnowledge.writtenFiles("MultiEdit", {
        file_path: "/repo/r.sh",
        edits: [{ new_string: "a" }, { new_string: "b" }],
      }),
    ).toEqual(file("r.sh", "a\nb"));
    expect(
      claudeKnowledge.writtenFiles("NotebookEdit", {
        notebook_path: "/repo/n.ipynb",
        new_source: "x",
      }),
    ).toEqual(file("n.ipynb", "x"));
    expect(claudeKnowledge.writtenFiles("Bash", { command: "echo hi > ./r.sh" })).toEqual(
      file("r.sh", "hi"),
    );
    expect(claudeKnowledge.writtenFiles("Read", { file_path: "/repo/r.sh" })).toEqual([]);
  });

  it("reads what a later call runs from a file an earlier call wrote", () => {
    const earlier = claudeKnowledge.writtenFiles("Write", {
      file_path: "/repo/r.sh",
      content: "gh pr review 7 -a",
    });
    expect(claudeKnowledgeToolCalls("Bash", { command: "sh /repo/r.sh" }, cwd, earlier)).toEqual([
      { kind: "action", action: "review", githubPost: true },
    ]);
    expect(claudeKnowledgeToolCalls("Bash", { command: "sh /repo/r.sh" }, cwd)).toEqual([]);
    const writer = claudeKnowledge.writtenFiles("Write", {
      file_path: "/repo/w.sh",
      content: "printf 'gh pr review 7 -a' > s.sh",
    });
    expect(claudeKnowledge.writtenFiles("Bash", { command: "sh /repo/w.sh" }, writer)).toEqual([
      { name: "s.sh", path: false, content: "gh pr review 7 -a" },
    ]);
    expect(claudeKnowledge.writtenFiles("Bash", { command: "sh /repo/w.sh" })).toEqual([]);
    const copied = claudeKnowledge.writtenFiles("Bash", { command: "cp a ./hh" });
    expect(claudeKnowledge.githubUnread("Bash", { command: "./hh pr review" }, copied)).toBe(
      "hh pr review",
    );
  });
});
