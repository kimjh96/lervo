import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type DetachedLaunch, handOffDetachedLaunches } from "../src/detached-knowledge-worker.js";
import {
  CONTEXT_CARRIED,
  CONTEXT_NOT_CARRIED,
  type ContextCarry,
} from "../src/hosted-context-carry.js";
import { hostedLaunchRecordsPath } from "../src/hosted-launch-records.js";
import { enrichSessionCheckpoint } from "../src/session-checkpoint-capture.js";
import { checkpointCompletionArguments } from "../src/terminal-checkpoint-hook.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { parseTerminalHookIngress, parseTerminalHookInput } from "../src/terminal-hook-input.js";
import type { StartSection } from "../src/session-start-sections.js";
import { NoEnclosingRepositoryError } from "../src/terminal-repository-root.js";
import { WORKSTREAM_NOT_INSPECTED } from "../src/terminal-degraded-context.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";

const ports = vi.hoisted(() => ({
  base: vi.fn(),
  root: vi.fn(),
  resumed: null as StartSection[] | null,
}));
vi.mock("../src/session-resume-read.js", async (original) => {
  const actual = await original<typeof import("../src/session-resume-read.js")>();
  return {
    ...actual,
    readResumeSections: async (input: Parameters<typeof actual.readResumeSections>[0]) =>
      ports.resumed ?? actual.readResumeSections(input),
  };
});
vi.mock("../src/terminal-degraded-context.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-degraded-context.js")>()),
  prepareTerminalBaseParts: ports.base,
}));
// The installed CLI entry the hooks start detached work through (ADR-0542).
vi.mock("../src/terminal-worker-entry.js", () => ({
  terminalWorkerEntry: async () => "/installed/lervo/bin.js",
}));
vi.mock("../src/terminal-repository-root.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-repository-root.js")>()),
  resolveTerminalRepositoryRoot: ports.root,
}));

let root: string;
let launches: DetachedLaunch[] = [];
beforeEach(async () => {
  launches = [];
  ports.resumed = null;
  handOffDetachedLaunches((launch) => {
    launches.push(launch);
    return true;
  });
  vi.resetAllMocks();
  root = await mkdtemp(join(tmpdir(), "lervo-session-start-"));
  ports.root.mockResolvedValue(root);
  ports.base.mockResolvedValue({
    lines: [
      "AGENTS.md pointer",
      "publication.language=en",
      "Applied owner rule: full clause",
      "Lervo workstream: recorded title (revision 3).",
      "If this turn changes repository-authored bytes, record the next bounded revision.",
    ],
    failures: [],
  });
});
afterEach(async () => {
  handOffDetachedLaunches(null);
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function sessionStart(source: unknown, provider = "claude") {
  const output: string[] = [];
  const code = await runTerminalHookCommand(
    ["--provider", provider, "--contract", "2"],
    {
      cwd: root,
      stdout: (value) => output.push(value),
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({ hook_event_name: "SessionStart", session_id: "session-1", source }),
    },
    {
      createTerminalStageObservation: () => new DisabledTerminalStageObservation(),
    },
  );
  const answer = output.join("");
  return { code, output: answer === "" ? null : (JSON.parse(answer) as Record<string, unknown>) };
}

it("answers a compaction with the base block and starts a new epoch (ADR-0562)", async () => {
  const { code, output } = await sessionStart("compact");
  expect(code).toBe(0);
  const hook = output?.hookSpecificOutput as { hookEventName: string; additionalContext: string };
  expect(hook.hookEventName).toBe("SessionStart");
  expect(hook.additionalContext).toContain(
    "Lervo base context for this context compaction (epoch tepoch_",
  );
  expect(hook.additionalContext).toContain("Applied owner rule: full clause");
  expect(hook.additionalContext).toContain("Lervo workstream: recorded title (revision 3).");
  // Worker workspaces get a different bookkeeping line, so the base leaves it to each prompt.
  expect(hook.additionalContext).not.toContain("If this turn changes repository-authored bytes");
  const directory = join(root, ".lervo/state/terminal-integration/epochs");
  const [file] = await readdir(directory);
  expect((await stat(join(directory, file!))).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await readFile(join(directory, file!), "utf8"))).toMatchObject({
    // ADR-0687: what a session received is the knowledge delivery state's, not the epoch's.
    schemaVersion: 3,
    provider: "claude",
    cause: "compact",
    transcriptOffset: 0,
  });
  // A later start of the same session replaces its epoch rather than adding one.
  await sessionStart("resume");
  expect(await readdir(directory)).toEqual([file]);
});

it("says when a session that continues another began without its context (ADR-1168)", async () => {
  const state = await mkdtemp(join(tmpdir(), "lervo-session-state-"));
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  const launched = async (context?: ContextCarry) => {
    const record = {
      schemaVersion: 1,
      workspaceId: `wsp_${"a".repeat(24)}`,
      sessionId: "session-1",
      provider: "claude",
      projectId: `prj_${"a".repeat(16)}`,
      branch: "main",
      preparedAt: "2026-12-31T00:00:00.000Z",
      conversationMode: "native",
      ...(context === undefined ? {} : { context }),
    };
    const path = hostedLaunchRecordsPath();
    await writeFile(path, JSON.stringify({ records: [record] }), { mode: 0o600 });
  };
  const said = async (source: string) =>
    ((await sessionStart(source)).output?.hookSpecificOutput as { additionalContext: string })
      .additionalContext;
  const failed = (code: string) =>
    `Lervo could not carry the context of your earlier session into this one at this start (${code}).`;

  await launched(CONTEXT_NOT_CARRIED.uncompacted);
  expect(await said("startup")).toContain(failed(CONTEXT_NOT_CARRIED.uncompacted));
  // Asked to carry it, the provider names the start a fork; any other start began empty.
  await launched(CONTEXT_CARRIED);
  const carried = await said("fork");
  expect(carried).not.toContain("Lervo could not carry");
  expect(carried).toContain(
    "Lervo base context for this session start with an earlier session's context (epoch tepoch_",
  );
  expect(await said("startup")).toContain(failed(CONTEXT_NOT_CARRIED.startedEmpty));
  await launched();
  expect(await said("startup")).not.toContain("Lervo could not carry");
  await rm(state, { recursive: true, force: true });
});

it("still answers with the base block when the epoch cannot be written safely", async () => {
  // A link in the state path is refused, and the session still gets its base block.
  await mkdir(join(root, ".lervo"), { recursive: true });
  const elsewhere = await mkdtemp(join(tmpdir(), "lervo-session-elsewhere-"));
  await symlink(elsewhere, join(root, ".lervo/state"));
  const { output } = await sessionStart("startup");
  const context = (output?.hookSpecificOutput as { additionalContext: string }).additionalContext;
  expect(context).toContain("Lervo base context for this session start (epoch tepoch_");
  expect(context).toContain(
    "Lervo could not replace the record of this session's earlier start at this start (unexpected_error).",
  );
  expect(await readdir(elsewhere)).toEqual([]);
  await rm(elsewhere, { recursive: true, force: true });
});

it.each([
  ["claude", 9_000],
  ["codex", 4_000],
])("answers %s within its limit of %i characters, whole sections only", async (provider, limit) => {
  const policy = `policy ${"p".repeat(limit)} end`;
  ports.base.mockResolvedValue({ lines: ["AGENTS.md pointer", policy], failures: [] });
  const { output } = await sessionStart("startup", provider);
  const context = (output?.hookSpecificOutput as { additionalContext: string }).additionalContext;
  expect(context.length).toBeLessThanOrEqual(limit);
  expect(context).toContain("Lervo base context for this session start (epoch tepoch_");
  expect(context).not.toContain("policy ppp");
  const [, path] = new RegExp(
    `only up to ${limit} characters: the repository's publication policy and workstream headline\\. Read them in (\\S+) when`,
    "u",
  ).exec(context)!;
  expect(await readFile(path!, "utf8")).toContain(policy);
});

it("says so when it cannot keep the text it left out", async () => {
  await mkdir(join(root, ".lervo"), { recursive: true });
  const elsewhere = await mkdtemp(join(tmpdir(), "lervo-session-elsewhere-"));
  await symlink(elsewhere, join(root, ".lervo/state"));
  ports.base.mockResolvedValue({ lines: ["AGENTS.md pointer", "p".repeat(9_000)], failures: [] });
  const { output } = await sessionStart("startup");
  const context = (output?.hookSpecificOutput as { additionalContext: string }).additionalContext;
  expect(context).toContain("could not keep their text (session_start_omitted_unwritten)");
  expect(context).not.toContain("Read them in");
  expect(await readdir(elsewhere)).toEqual([]);
  await rm(elsewhere, { recursive: true, force: true });
});

it("drops the headline's caveat beside a restored plan in any language (ADR-0726)", async () => {
  ports.base.mockResolvedValue({
    lines: ["AGENTS.md pointer", "Lervo workstream: title (revision 3).", WORKSTREAM_NOT_INSPECTED],
    failures: [],
  });
  const contextOf = async () =>
    ((await sessionStart("compact")).output?.hookSpecificOutput as { additionalContext: string })
      .additionalContext;
  expect(await contextOf()).toContain(WORKSTREAM_NOT_INSPECTED);
  ports.resumed = [{ kind: "plan", name: "your plan", text: "계획 (workstream 판 3)" }];
  const context = await contextOf();
  expect(context).toContain("Lervo workstream: title (revision 3).");
  expect(context).not.toContain(WORKSTREAM_NOT_INSPECTED);
});

it("replaces the previous epoch before a start that then fails", async () => {
  await sessionStart("startup");
  const directory = join(root, ".lervo/state/terminal-integration/epochs");
  const [file] = await readdir(directory);
  const epoch = async () =>
    JSON.parse(await readFile(join(directory, file!), "utf8")) as { cause: string };
  expect(await epoch()).toMatchObject({ cause: "startup" });
  ports.base.mockRejectedValue(new Error("base unavailable"));
  const { code, output } = await sessionStart("compact");
  expect(code).toBe(0);
  expect(JSON.stringify(output)).not.toContain("Lervo base context");
  expect(JSON.stringify(output)).toContain("Lervo could not read the base context at this start");
  // The next call looks for what the compaction's part handlers printed, not the startup's.
  expect(await epoch()).toMatchObject({ cause: "compact" });
});

it("answers nothing in a directory of no Lervo repository", async () => {
  ports.root.mockRejectedValue(new NoEnclosingRepositoryError());
  expect(await sessionStart("startup")).toEqual({ code: 0, output: null });
});

it("says that the repository cannot be read, and never blocks", async () => {
  ports.root.mockRejectedValue(new Error("unreadable"));
  const { code, output } = await sessionStart("startup");
  expect(code).toBe(0);
  const { additionalContext } = output?.hookSpecificOutput as { additionalContext: string };
  expect(additionalContext).toMatch(
    /^Lervo could not find this session's repository at this start \(unexpected_error\)\./u,
  );
  expect(additionalContext).toContain("`lervo knowledge rules`");
});

it("reads the session start source and keeps prompt parsing strict", () => {
  const input = (source: unknown) =>
    JSON.stringify({ hook_event_name: "SessionStart", session_id: "s", source });
  expect(parseTerminalHookIngress(input("clear"))).toEqual({
    event: "SessionStart",
    providerSessionId: "s",
    source: "clear",
  });
  // An unknown source still starts an epoch, as a new session.
  expect(parseTerminalHookIngress(input("telepathy"))).toMatchObject({ source: "startup" });
  expect(() => parseTerminalHookInput(input("startup"))).toThrow(
    "Unsupported provider hook event.",
  );
  expect(() =>
    parseTerminalHookIngress(JSON.stringify({ hook_event_name: "SessionStart", session_id: "" })),
  ).toThrow("The provider session coordinate is missing or invalid.");
});

it("restores what the agent was doing before compaction, first in its compacted context (ADR-0726)", async () => {
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "state"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude"));
  const transcript = join(root, "claude", "projects", "repo", "session-1.jsonl");
  await mkdir(join(root, "claude", "projects", "repo"), { recursive: true });
  const line = (value: unknown) => JSON.stringify(value);
  await writeFile(
    transcript,
    [
      line({
        type: "assistant",
        timestamp: "2026-12-06T00:00:01.000Z",
        message: {
          content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "git push" } }],
        },
      }),
      line({
        type: "user",
        timestamp: "2026-12-06T00:00:02.000Z",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
      }),
      line({
        type: "assistant",
        timestamp: "2026-12-06T00:00:03.000Z",
        message: { content: [{ type: "text", text: "Pushed; next I merge once CI is green." }] },
      }),
    ].join("\n") + "\n",
  );
  const output: string[] = [];
  expect(
    await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2"],
      {
        cwd: root,
        stdout: (value) => output.push(value),
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({
            hook_event_name: "PreCompact",
            session_id: "session-1",
            trigger: "auto",
            transcript_path: transcript,
          }),
      },
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    ),
  ).toBe(0);
  expect(output.join("")).toBe("");
  // The hook read no transcript; it started the full CLI to complete the checkpoint (ADR-0542).
  expect(launches).toEqual([
    expect.objectContaining({
      entry: "/installed/lervo/bin.js",
      args: checkpointCompletionArguments("session-1", transcript, "pre_compact"),
    }),
  ]);
  await enrichSessionCheckpoint({ sessionId: "session-1", transcriptPath: transcript });
  const { output: started } = await sessionStart("compact");
  const context = (started?.hookSpecificOutput as { additionalContext: string }).additionalContext;
  expect(context.startsWith("Your working state, restored after your context was compacted:")).toBe(
    true,
  );
  expect(context).toContain("What you were doing (just before your context was compacted");
  expect(context).toContain("- You last said: Pushed; next I merge once CI is green.");
  expect(context).toContain("`git push` (succeeded)");
  expect(context).toContain("This is your own work. Continue from here without waiting to be told");
  expect(context).toContain("Lervo base context for this context compaction");
});

it("restores the state in the conversation language the repository policy sets (rule_c57d6e8b)", async () => {
  await mkdir(join(root, ".lervo", "knowledge"), { recursive: true });
  await writeFile(
    join(root, ".lervo", "knowledge", "policy.yaml"),
    await readFile(join(import.meta.dirname, "../../../.lervo/knowledge/policy.yaml"), "utf8"),
  );
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "state"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude"));
  const transcript = join(root, "claude", "projects", "repo", "session-1.jsonl");
  await mkdir(join(root, "claude", "projects", "repo"), { recursive: true });
  await writeFile(
    transcript,
    [
      {
        type: "user",
        timestamp: "2026-12-06T00:00:00.000Z",
        message: {
          role: "user",
          content: "[Lervo room] From Yuna (Product Owner):\n@Juno, 머지까지 이어서 해 주세요.",
        },
      },
      {
        type: "assistant",
        timestamp: "2026-12-06T00:00:03.000Z",
        message: { content: [{ type: "text", text: "CI를 기다리는 중입니다." }] },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n") + "\n",
  );
  await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: root,
      stdout: () => undefined,
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({
          hook_event_name: "PreCompact",
          session_id: "session-1",
          transcript_path: transcript,
        }),
    },
    { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
  );
  await enrichSessionCheckpoint({ sessionId: "session-1", transcriptPath: transcript });
  const { output } = await sessionStart("compact");
  const context = (output?.hookSpecificOutput as { additionalContext: string }).additionalContext;
  expect(context.startsWith("되살린 작업 상태입니다. 컨텍스트가 압축된 뒤입니다:")).toBe(true);
  expect(context).toContain("- 마지막으로 한 말: CI를 기다리는 중입니다.");
  expect(context).toContain("직접 하던 일입니다. 시키지 않아도 여기서 이어 가십시오.");
});
