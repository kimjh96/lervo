import {
  evaluateHostedSessionContract,
  HOSTED_CONTEXT_BUDGET_TOKENS,
} from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import {
  createClaudeHostedSessionAdapter,
  forgetClaudeSystemPromptSupport,
  probeClaudeSystemPromptSupport,
} from "../src/index.js";

const sessionId = "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c";
const adapter = createClaudeHostedSessionAdapter("/opt/claude");

describe("the session block in Claude Code's system prompt (ADR-0728)", () => {
  const current = createClaudeHostedSessionAdapter("/opt/claude", {
    version: "2.1.330",
    snapshotOption: true,
  });
  const systemPrompt = { text: "Lervo session block", path: "/state/prompt.md" };
  const flags = [
    "--append-system-prompt-file",
    "/state/prompt.md",
    "--system-prompt-snapshot",
    "off",
  ];
  const contains = (args: readonly string[]) =>
    args.some((_, index) => flags.every((flag, offset) => args[index + offset] === flag));

  it("passes the common hosted-session checks with the file declared", () => {
    expect(current.capabilities.systemPromptFile).toBe(true);
    expect(evaluateHostedSessionContract(current, "/work/repo")).toEqual([]);
  });

  it("appends the file with the snapshot off for a new session and a resume in both modes", () => {
    for (const mode of ["native", "cli"] as const)
      for (const start of [{ kind: "new", instruction: "Go." }, { kind: "resume" }] as const) {
        const launch = current.prepareLaunch({
          sessionId,
          mode,
          workingDirectory: "/work/repo",
          start,
          systemPrompt,
        });
        expect(contains(launch.arguments), `${mode} ${start.kind}`).toBe(true);
        expect(launch.systemPromptFile).toEqual({
          path: "/state/prompt.md",
          content: "Lervo session block",
        });
        expect(launch.arguments).not.toContain("Lervo session block");
      }
  });

  it("passes neither option for a launch without the block", () => {
    const launch = current.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "resume" },
    });
    expect(launch.arguments).not.toContain("--append-system-prompt-file");
    expect(launch.arguments).not.toContain("--system-prompt-snapshot");
    expect(launch.systemPromptFile).toBeNull();
  });

  it("names the version of a Claude Code without the snapshot option and refuses the block", () => {
    const older = createClaudeHostedSessionAdapter("/opt/claude", {
      version: "2.0.9",
      snapshotOption: false,
    });
    expect(older.capabilities.systemPromptFile).toBe(false);
    expect(older.systemPromptFileUnavailable).toEqual({ version: "2.0.9" });
    expect(evaluateHostedSessionContract(older, "/work/repo")).toEqual([]);
    expect(() =>
      older.prepareLaunch({
        sessionId,
        mode: "cli",
        workingDirectory: "/work/repo",
        start: { kind: "new" },
        systemPrompt,
      }),
    ).toThrow(/system prompt/u);
    const launch = older.prepareLaunch({
      sessionId,
      mode: "cli",
      workingDirectory: "/work/repo",
      start: { kind: "new" },
    });
    expect(launch.arguments).not.toContain("--append-system-prompt-file");
    expect(launch.arguments).not.toContain("--system-prompt-snapshot");
    // An adapter that was never probed declares nothing and names no version.
    expect(adapter.capabilities.systemPromptFile).toBe(false);
    expect(adapter.systemPromptFileUnavailable).toBeUndefined();
  });

  it("probes --help once per executable and version", async () => {
    forgetClaudeSystemPromptSupport();
    const calls: string[] = [];
    let version = "2.1.330 (Claude Code)\n";
    const run = async (executable: string, args: readonly string[]) => {
      calls.push(`${executable} ${args.join(" ")}`);
      if (args[0] === "--version") return version;
      return version.startsWith("2.1.330")
        ? "  --append-system-prompt <prompt>\n  --system-prompt-snapshot <on|off>  Record it once\n"
        : "  --append-system-prompt <prompt>\n";
    };
    expect(await probeClaudeSystemPromptSupport("/opt/claude", run)).toEqual({
      version: "2.1.330",
      snapshotOption: true,
    });
    expect(await probeClaudeSystemPromptSupport("/opt/claude", run)).toEqual({
      version: "2.1.330",
      snapshotOption: true,
    });
    expect(calls.filter((call) => call.endsWith("--help"))).toHaveLength(1);
    version = "2.0.9 (Claude Code)\n";
    expect(await probeClaudeSystemPromptSupport("/opt/claude", run)).toEqual({
      version: "2.0.9",
      snapshotOption: false,
    });
    expect(calls.filter((call) => call.endsWith("--help"))).toHaveLength(2);
  });

  it("says why when --help cannot tell, never calls the CLI old, and asks again next time", async () => {
    forgetClaudeSystemPromptSupport();
    let help: () => string = () => {
      throw Object.assign(new Error("timed out"), { killed: true });
    };
    const run = async (_executable: string, args: readonly string[]) =>
      args[0] === "--version" ? "2.1.330 (Claude Code)" : help();
    expect(await probeClaudeSystemPromptSupport("/opt/claude", run)).toEqual({
      version: "2.1.330",
      snapshotOption: null,
      failure: "help_timed_out",
    });
    help = () => {
      throw Object.assign(new Error("exit 1"), { code: 1 });
    };
    expect((await probeClaudeSystemPromptSupport("/opt/claude", run)).failure).toBe("help_failed");
    // A help text that lists no option Lervo knows tells nothing either.
    help = () => "";
    expect((await probeClaudeSystemPromptSupport("/opt/claude", run)).failure).toBe(
      "help_unrecognized",
    );
    // None of these answers was kept: the next launch reads the help again.
    help = () => "  --append-system-prompt <prompt>\n  --system-prompt-snapshot <on|off>\n";
    expect(await probeClaudeSystemPromptSupport("/opt/claude", run)).toEqual({
      version: "2.1.330",
      snapshotOption: true,
    });
  });

  it("declares nothing for a probe that could not tell, and names the reason, not a version to upgrade", () => {
    const unknown = createClaudeHostedSessionAdapter("/opt/claude", {
      version: "2.1.330",
      snapshotOption: null,
      failure: "help_timed_out",
    });
    expect(unknown.capabilities.systemPromptFile).toBe(false);
    expect(unknown.systemPromptFileUnavailable).toBeUndefined();
    expect(unknown.systemPromptFileUnchecked).toEqual({
      version: "2.1.330",
      reason: "help_timed_out",
    });
    expect(evaluateHostedSessionContract(unknown, "/work/repo")).toEqual([]);
  });
});

describe("Claude Code hosted sessions", () => {
  it("passes the common hosted-session checks", () => {
    expect(evaluateHostedSessionContract(adapter, "/work/repo")).toEqual([]);
  });

  it("runs the native conversation with structured streams and sends the instruction through them", () => {
    const launch = adapter.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "new", instruction: "Fix the build." },
      model: "opus",
    });
    expect(launch.program).toBe("/opt/claude");
    expect(launch.arguments).toEqual([
      "--print",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--replay-user-messages",
      "--permission-mode",
      "bypassPermissions",
      "--session-id",
      sessionId,
      "--model",
      "opus",
    ]);
    expect(launch.initialInput).toBe("Fix the build.");
  });

  it("compacts the session at the context budget, in its settings, for a new session and a resume (ADR-0740)", () => {
    const hooks = { settingsPath: "/state/session.json", command: "lervo workspace hook" };
    for (const start of [{ kind: "new" } as const, { kind: "resume" } as const]) {
      const launch = adapter.prepareLaunch({
        sessionId,
        mode: "native",
        workingDirectory: "/work/repo",
        start,
        hooks,
      });
      expect(JSON.parse(launch.settingsFile!.content)).toMatchObject({
        autoCompactWindow: HOSTED_CONTEXT_BUDGET_TOKENS,
      });
    }
    const chosen = adapter.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "resume" },
      hooks,
      contextBudget: 150_000,
    });
    expect(JSON.parse(chosen.settingsFile!.content).autoCompactWindow).toBe(150_000);
    expect(HOSTED_CONTEXT_BUDGET_TOKENS).toBe(200_000);
  });

  it("runs a read-access session that refuses every tool its rules do not allow", () => {
    const launch = adapter.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "new", instruction: "Is the Retry-After header in seconds?" },
      access: "read",
    });
    expect(launch.arguments).not.toContain("bypassPermissions");
    const mode = launch.arguments.indexOf("--permission-mode");
    expect(launch.arguments[mode + 1]).toBe("dontAsk");
    const allowed = launch.arguments[launch.arguments.indexOf("--allowedTools") + 1]?.split(",");
    expect(allowed).toEqual(
      expect.arrayContaining(["Read", "Grep", "WebSearch", "Bash(git log *)"]),
    );
    expect(allowed).not.toEqual(expect.arrayContaining(["Edit"]));
    expect(allowed?.some((rule) => rule === "Bash" || rule.startsWith("Write"))).toBe(false);
  });

  it("asks its questions with choices through the stream only when the interface answers them", () => {
    const intent = {
      sessionId,
      mode: "native" as const,
      workingDirectory: "/work/repo",
      start: { kind: "new" as const, instruction: "Plan the release." },
    };
    expect(adapter.prepareLaunch(intent).arguments).not.toContain("--permission-prompt-tool");
    const asking = adapter.prepareLaunch({ ...intent, questions: true }).arguments;
    expect(asking[asking.indexOf("--permission-prompt-tool") + 1]).toBe("stdio");
  });

  it("runs the agent's model at its effort, by Claude Code's aliases", () => {
    expect(adapter.models?.strong.model).toBe("opus");
    const args = adapter.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "new", instruction: "Plan the release." },
      model: "opus",
      effort: "xhigh",
    }).arguments;
    expect(args[args.indexOf("--model") + 1]).toBe("opus");
    expect(args[args.indexOf("--effort") + 1]).toBe("xhigh");
  });

  it("adds Lervo's start and end handlers through a session-scoped settings file", () => {
    const hooks = {
      settingsPath: "/state/hosted-settings/session.json",
      command: "lervo workspace hook --provider claude",
    };
    for (const mode of ["native", "cli"] as const) {
      const launch = adapter.prepareLaunch({
        sessionId,
        mode,
        workingDirectory: "/work/repo",
        start: { kind: "resume" },
        hooks,
      });
      const at = launch.arguments.indexOf("--settings");
      expect(launch.arguments[at + 1]).toBe(hooks.settingsPath);
      expect(launch.settingsFile?.path).toBe(hooks.settingsPath);
      const settings = JSON.parse(launch.settingsFile?.content ?? "{}") as {
        hooks: Record<string, { hooks: { type: string; command: string; timeout: number }[] }[]>;
      };
      expect(Object.keys(settings.hooks)).toEqual(["SessionStart", "SessionEnd"]);
      for (const entries of Object.values(settings.hooks))
        expect(entries).toEqual([
          { hooks: [{ type: "command", command: hooks.command, timeout: 10 }] },
        ]);
      // Nothing else in the user's settings is touched: no other keys, no disableAllHooks.
      expect(Object.keys(settings)).toEqual(["hooks", "autoCompactWindow"]);
    }
    const plain = adapter.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "resume" },
    });
    expect(plain.settingsFile).toBeNull();
    expect(plain.arguments).not.toContain("--settings");
  });

  it("adds Lervo's terminal hooks only for the events the project lacks", () => {
    const launch = adapter.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "resume" },
      hooks: {
        settingsPath: "/state/hosted-settings/session.json",
        command: "lervo workspace hook --provider claude",
        terminal: {
          command: "lervo terminal hook --provider claude --contract 2",
          events: [
            { name: "SessionStart", matcher: "resume|compact" },
            { name: "UserPromptSubmit" },
          ],
        },
      },
    });
    const settings = JSON.parse(launch.settingsFile?.content ?? "{}") as {
      hooks: Record<string, { hooks: { command: string; timeout: number }[] }[]>;
    };
    const commands = (event: string) =>
      (settings.hooks[event] ?? []).flatMap((entry) => entry.hooks.map((hook) => hook.command));
    expect(Object.keys(settings.hooks)).toEqual(["SessionStart", "SessionEnd", "UserPromptSubmit"]);
    expect(commands("SessionStart")).toEqual([
      "lervo workspace hook --provider claude",
      "lervo terminal hook --provider claude --contract 2",
    ]);
    expect(commands("UserPromptSubmit")).toEqual([
      "lervo terminal hook --provider claude --contract 2",
    ]);
    expect(settings.hooks.UserPromptSubmit?.[0]?.hooks[0]?.timeout).toBe(30);
    // The SessionStart handler answers only the sources the project's own hook leaves out.
    expect((settings.hooks.SessionStart?.[1] as { matcher?: string }).matcher).toBe(
      "resume|compact",
    );
    expect(settings.hooks.Stop).toBeUndefined();
  });

  it("gives a pre-tool claim handler its tools and a shorter timeout", () => {
    const launch = adapter.prepareLaunch({
      sessionId,
      mode: "native",
      workingDirectory: "/work/repo",
      start: { kind: "resume" },
      hooks: {
        settingsPath: "/state/hosted-settings/session.json",
        command: "lervo workspace hook --provider claude",
        terminal: {
          command: "lervo terminal hook --provider claude --contract 2",
          claimCommand: "lervo terminal hook --provider claude --contract 2 --claim",
          events: [{ name: "PreToolUse", matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash" }],
        },
      },
    });
    const settings = JSON.parse(launch.settingsFile?.content ?? "{}") as {
      hooks: Record<string, { matcher?: string; hooks: { timeout: number }[] }[]>;
    };
    expect(settings.hooks.PreToolUse).toEqual([
      {
        matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash",
        hooks: [
          {
            type: "command",
            command: "lervo terminal hook --provider claude --contract 2 --claim",
            timeout: 60,
          },
        ],
      },
    ]);
  });

  it("resumes the CLI conversation without permission overrides", () => {
    const launch = adapter.prepareLaunch({
      sessionId,
      mode: "cli",
      workingDirectory: "/work/repo",
      start: { kind: "resume" },
    });
    expect(launch.arguments).toEqual(["--resume", sessionId]);
    expect(launch.initialInput).toBeNull();
  });
});
