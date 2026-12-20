import { createClaudeHostedSessionAdapter } from "@lervo/adapter-claude";
import { createCodexHostedSessionAdapter } from "@lervo/adapter-codex";
import { workspaceStartBaseSchema } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import type { HostedSessionEvent } from "../src/hosted-session-events.js";
import { WORKSPACE_BASE_NOTICES, type WorkspaceBase } from "../src/workspace-base.js";
import {
  branchFor,
  objectiveFor,
  startWorkspace,
  titleFor,
  type WorkspacePlacement,
  type WorkspaceStartPorts,
  workspacePathFor,
} from "../src/workspace-start.js";

beforeEach(() => {
  vi.stubEnv("LERVO_WORKSPACES_HOME", "/lervo/workspaces");
});

const request = {
  instruction: "Fix the flaky login test\nIt fails on CI about once a day.",
  mode: "native" as const,
  repositoryRoot: "/work/lervo",
  projectId: "prj_0123456789abcdef",
  baseCommit: "a".repeat(40),
  workspaceId: "wsp_0123456789abcdef01234567",
  sessionId: "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c",
  suffix: "1a2b3c",
  hooks: {
    settingsPath: "/state/hosted-settings/0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c.json",
    command: "lervo workspace hook --provider claude",
  },
};

function ports(fail?: "workspace" | "workstream" | "record" | "undo" | "undoOnce") {
  let removals = 0;
  const effects: string[] = [];
  const records: HostedLaunchRecord[] = [];
  const settings: { path: string; content: string }[] = [];
  const events: HostedSessionEvent[] = [];
  const value: WorkspaceStartPorts = {
    adapter: createClaudeHostedSessionAdapter("/opt/claude"),
    async provisionWorkspace(placement) {
      effects.push(`provision ${placement.branch} at ${placement.workspacePath}`);
      if (fail === "workspace")
        throw Object.assign(new Error("git failed"), { code: "host_git_failed" });
    },
    async removeWorkspace(placement) {
      effects.push(`remove ${placement.branch}`);
      removals += 1;
      if (fail === "undo")
        throw Object.assign(new Error("still there"), { code: "host_git_failed" });
      if (fail === "undoOnce" && removals === 1) throw new Error("index.lock exists");
    },
    async startWorkstream(input) {
      effects.push(`workstream ${input.title}`);
      if (fail === "workstream" || fail === "undo" || fail === "undoOnce")
        throw new Error("workstream failed");
      return "wks_0123456789abcdef01234567";
    },
    async recordLaunch(record) {
      if (fail === "record") throw new Error("disk full");
      records.push(record);
    },
    async writeSettings(file) {
      settings.push(file);
    },
    async recordEvents(recorded) {
      events.push(...recorded);
      return "recorded";
    },
    now: () => new Date("2026-11-23T00:00:00.000Z"),
  };
  return { value, effects, records, settings, events };
}

async function failure(run: Promise<unknown>): Promise<CommandFailure> {
  const error = await run.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(CommandFailure);
  return error as CommandFailure;
}

describe("workspace names", () => {
  it("derives the title, objective, branch, and path from the instruction", () => {
    expect(titleFor("  Fix   the build \n details")).toBe("Fix the build");
    expect([...titleFor("word ".repeat(40))].length).toBeLessThanOrEqual(80);
    expect(objectiveFor("x".repeat(9000)).length).toBe(8192);
    expect(branchFor("Fix the flaky login test!", "1a2b3c")).toBe(
      "lervo/fix-the-flaky-login-test-1a2b3c",
    );
    expect(branchFor("로그인 테스트 고쳐줘", "1a2b3c")).toBe("lervo/work-1a2b3c");
    expect(branchFor("a ".repeat(40) + "z".repeat(50), "1a2b3c").length).toBeLessThan(60);
    expect(workspacePathFor("/work/lervo", "lervo/fix-1a2b3c", "/home/me/lervo/workspaces")).toBe(
      "/home/me/lervo/workspaces/lervo/fix-1a2b3c",
    );
  });
});

describe("workspace start", () => {
  it("creates the workspace and workstream, then prepares and records the launch", async () => {
    const fake = ports();
    const result = await startWorkspace(request, fake.value);
    expect(fake.effects).toEqual([
      "provision lervo/fix-the-flaky-login-test-1a2b3c at /lervo/workspaces/lervo/fix-the-flaky-login-test-1a2b3c",
      "workstream Fix the flaky login test",
    ]);
    expect(result).toMatchObject({
      status: "started",
      workstreamId: "wks_0123456789abcdef01234567",
      branch: "lervo/fix-the-flaky-login-test-1a2b3c",
      provider: "claude",
      launch: { mode: "native", initialInput: request.instruction },
    });
    expect(fake.records).toHaveLength(1);
    // The record names the branch, which Git already shows, but never holds the instruction.
    expect(JSON.stringify(fake.records)).not.toContain("once a day");
    expect(fake.records[0]?.argumentDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
  });

  it("names the writing agent in the session's environment and records the participants", async () => {
    const fake = ports();
    const writer = `agt_${"1".repeat(24)}`;
    const reader = `agt_${"2".repeat(24)}`;
    const result = await startWorkspace(
      { ...request, participants: { agentId: writer, participants: [writer, reader] } },
      fake.value,
    );
    expect(result.launch.environment).toMatchObject({ LERVO_AGENT_ID: writer });
    expect(fake.records[0]).toMatchObject({ agentId: writer, participants: [writer, reader] });
    // The events keep their shapes; the agents live in the launch record.
    expect(fake.events.map((event) => event.type)).toEqual([
      "application.workspace.started",
      "terminal.session.launch_prepared",
    ]);
  });

  it("runs the coordination stage last, only for a lead, and reports what it found", async () => {
    const fake = ports();
    const writer = `agt_${"1".repeat(24)}`;
    const requests: unknown[] = [];
    fake.value.coordinate = async (coordination) => {
      requests.push(coordination);
      // The lead's launch, the second start's, is prepared and recorded before the stage runs.
      expect(fake.records).toHaveLength(2);
      return { status: "inactive", code: "coordination_inactive" };
    };
    expect((await startWorkspace(request, fake.value)).coordination).toBeUndefined();
    const result = await startWorkspace(
      { ...request, participants: { agentId: writer, participants: [writer] } },
      fake.value,
    );
    expect(result.coordination).toEqual({ status: "inactive", code: "coordination_inactive" });
    expect(requests).toEqual([
      {
        repositoryRoot: request.repositoryRoot,
        workspacePath: "/lervo/workspaces/lervo/fix-the-flaky-login-test-1a2b3c",
        conversationId: request.workspaceId,
        workstreamId: "wks_0123456789abcdef01234567",
        leadAgentId: writer,
        provider: "claude",
        sessionId: request.sessionId,
      },
    ]);
  });

  it("asks through the stream and records it when the session host answers questions", async () => {
    const fake = ports();
    const result = await startWorkspace(
      { ...request, mode: "native", questions: true },
      fake.value,
    );
    const args = result.launch.arguments;
    expect(args[args.indexOf("--permission-prompt-tool") + 1]).toBe("stdio");
    expect(fake.records[0]).toMatchObject({ questions: true });
    // A conversation in the terminal asks in prose.
    const terminal = ports();
    const typed = await startWorkspace(
      { ...request, mode: "cli", questions: true },
      terminal.value,
    );
    expect(typed.launch.arguments).not.toContain("--permission-prompt-tool");
  });

  it("writes the session's settings file, digests it, and records two events", async () => {
    const fake = ports();
    const result = await startWorkspace(request, fake.value);
    expect(fake.settings.map((file) => file.path)).toEqual([request.hooks.settingsPath]);
    expect(result.launch.arguments).toContain(request.hooks.settingsPath);
    expect(fake.records[0]?.settingsDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(fake.events.map((event) => event.type)).toEqual([
      "application.workspace.started",
      "terminal.session.launch_prepared",
    ]);
    const payloads = JSON.stringify(fake.events);
    expect(payloads).not.toContain(request.sessionId);
    expect(payloads).not.toContain("once a day");
    expect(fake.events[1]?.payload).toMatchObject({
      provider: "claude",
      conversationMode: "native",
      workspaceId: request.workspaceId,
    });
    expect(result.hostedEvents).toBe("recorded");
  });

  it("records no events before the launch exists", async () => {
    const fake = ports("record");
    await failure(startWorkspace(request, fake.value));
    expect(fake.events).toEqual([]);
  });

  it.each([
    ["workspace", "workspace"],
    ["workstream", "workstream"],
    ["record", "launch"],
  ] as const)("undoes every stage when the %s step fails", async (step, stage) => {
    const fake = ports(step);
    const error = await failure(startWorkspace(request, fake.value));
    expect(error.code).toBe("workspace_start_failed");
    expect(error.details).toMatchObject({ stage, rolledBack: true });
    expect(fake.effects.at(-1)).toBe("remove lervo/fix-the-flaky-login-test-1a2b3c");
  });

  it("reports a rollback that did not finish, and why", async () => {
    const fake = ports("undo");
    const error = await failure(startWorkspace(request, fake.value));
    expect(error.details).toMatchObject({
      stage: "workstream",
      rolledBack: false,
      rollbackCause: "host_git_failed",
    });
    // The removal was tried twice before the start gave up.
    expect(fake.effects.filter((effect) => effect.startsWith("remove "))).toHaveLength(2);
  });

  it("finishes a rollback whose first removal hit a passing lock", async () => {
    const fake = ports("undoOnce");
    const error = await failure(startWorkspace(request, fake.value));
    expect(error.details).toMatchObject({ stage: "workstream", rolledBack: true });
    expect(error.details).not.toHaveProperty("rollbackCause");
  });

  it("refuses a conversation mode the provider lacks before changing anything", async () => {
    const fake = ports();
    let chosen = false;
    const codex = {
      ...fake.value,
      adapter: createCodexHostedSessionAdapter("/opt/codex"),
      chooseBase: async () => {
        chosen = true;
        return base;
      },
    };
    const error = await failure(startWorkspace(request, codex));
    expect(error.code).toBe("conversation_mode_unsupported");
    expect(fake.effects).toEqual([]);
    expect(chosen).toBe(false);
  });

  it("starts from the chosen base, carries no commits (ADR-0704), and records where", async () => {
    const fake = ports();
    const placements: WorkspacePlacement[] = [];
    const result = await startWorkspace(request, {
      ...fake.value,
      chooseBase: async () => base,
      async provisionWorkspace(placement) {
        placements.push(placement);
        await fake.value.provisionWorkspace(placement);
      },
    });
    expect(placements[0]).toMatchObject({ baseCommit: base.commit });
    expect(fake.records[0]?.base).toEqual({
      commit: base.commit,
      source: "upstream",
      upstream: "origin/main",
      notice: null,
    });
    expect(result.base).toEqual({
      source: "upstream",
      upstream: "origin/main",
      notice: null,
      replayed: 0,
      skipped: 0,
      carried: 0,
    });
  });
});

describe("a worktree without project hooks", () => {
  it("launches with Lervo's terminal hooks for the events its project lacks", async () => {
    const fake = ports();
    const asked: string[] = [];
    await startWorkspace(request, {
      ...fake.value,
      async terminalHooks(workspacePath) {
        asked.push(workspacePath);
        return {
          command:
            "node /home/me/.lervo/terminal-hooks/launcher.mjs --provider claude --contract 2",
          events: [{ name: "Stop" }],
          via: "launcher",
        };
      },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.endsWith("/fix-the-flaky-login-test-1a2b3c")).toBe(true);
    const settings = JSON.parse(fake.settings[0]?.content ?? "{}") as {
      hooks: Record<string, unknown[]>;
    };
    expect(Object.keys(settings.hooks)).toEqual(["SessionStart", "SessionEnd", "Stop"]);
    expect(fake.records[0]?.terminalHooks).toEqual({ events: ["Stop"], via: "launcher" });
  });

  it("warms the worktree's snapshot cache before the launch, and goes on when warming fails", async () => {
    for (const fails of [false, true]) {
      const fake = ports();
      const order: string[] = [];
      const result = await startWorkspace(request, {
        ...fake.value,
        async warmRepositorySnapshot(workspacePath) {
          order.push(`warm ${workspacePath.endsWith("/fix-the-flaky-login-test-1a2b3c")}`);
          if (fails) throw new Error("snapshot failed");
        },
        async recordLaunch(record) {
          order.push("launch recorded");
          await fake.value.recordLaunch(record);
        },
      });
      expect(order).toEqual(["warm true", "launch recorded"]);
      expect(result.workspaceId).toMatch(/^wsp_/u);
    }
  });

  it("lets the warm-up finish before it rolls back a failed workstream stage and answers", async () => {
    const fake = ports("workstream");
    let finish = (): void => undefined;
    const run = startWorkspace(request, {
      ...fake.value,
      warmRepositorySnapshot: async () => {
        fake.effects.push("warm started");
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        fake.effects.push("warm finished");
      },
    });
    let settled = false;
    void run.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.waitFor(() =>
      expect(fake.effects).toContain(`workstream ${titleFor(request.instruction)}`),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The workstream stage failed, yet the warm-up still writes, so nothing is removed or answered.
    expect(settled).toBe(false);
    expect(fake.effects.some((effect) => effect.startsWith("remove "))).toBe(false);
    finish();
    const error = await failure(run);
    expect(error.details).toMatchObject({ stage: "workstream", rolledBack: true });
    const effects = fake.effects.filter((effect) => /^(warm finished|remove )/u.test(effect));
    expect(effects).toEqual([
      "warm finished",
      `remove ${branchFor(titleFor(request.instruction), request.suffix)}`,
    ]);
  });
});

describe("the base's notices", () => {
  it("all fit the session-host contract, which stays open to notices a later CLI adds", () => {
    const [string] = workspaceStartBaseSchema.properties.notice.anyOf;
    const pattern = new RegExp(string.pattern, "u");
    for (const notice of WORKSPACE_BASE_NOTICES) expect(pattern.test(notice), notice).toBe(true);
  });
});

describe("a base that cannot be chosen", () => {
  it("starts from the request's base commit and says why", async () => {
    const fake = ports();
    await startWorkspace(request, {
      ...fake.value,
      chooseBase: (fallback) => Promise.reject(new Error(`no default branch for ${fallback}`)),
    });
    expect(fake.records[0]?.base).toMatchObject({
      commit: request.baseCommit,
      source: "local",
      notice: "base_unresolved",
    });
  });
});

const base: WorkspaceBase = {
  commit: "b".repeat(40),
  source: "upstream",
  upstream: "origin/main",
  notice: null,
};
