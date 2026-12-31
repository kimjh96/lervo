import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CLAUDE_SESSION_MARKERS,
  claudeTranscriptPath,
  createClaudeHostedSessionAdapter,
  readClaudeTranscript,
} from "../src/index.js";

const session = {
  sessionId: "01c2ec6c-85b1-4314-8dd6-4a7ab3389659",
  workingDirectory: "/Users/me/orca/lervo-wt/work-3b756e",
};
const at = (second: number) => `2026-11-23T05:19:${String(second).padStart(2, "0")}.000Z`;

/** A transcript as Claude Code writes it: both modes' turns, with lines the conversation omits. */
const lines = [
  { type: "session-owner", sessionId: session.sessionId },
  // A turn Claude Code itself sends the agent, such as a background task's notification.
  {
    type: "user",
    timestamp: at(0),
    origin: { kind: "task-notification", producer: "session-task" },
    message: {
      role: "user",
      content: "<task-notification>\n<task-id>b3fyxz6a6</task-id>\n</task-notification>",
    },
  },
  { type: "user", timestamp: at(1), message: { role: "user", content: "테스트" } },
  {
    type: "assistant",
    timestamp: at(2),
    message: { content: [{ type: "thinking", thinking: "…" }] },
  },
  {
    type: "assistant",
    timestamp: at(3),
    message: {
      content: [{ type: "tool_use", id: "tool_1", name: "Bash", input: { command: "git status" } }],
    },
  },
  {
    type: "user",
    timestamp: at(4),
    message: {
      content: [{ type: "tool_result", tool_use_id: "tool_1", content: "clean", is_error: false }],
    },
  },
  {
    type: "assistant",
    timestamp: at(5),
    message: { content: [{ type: "text", text: "변경 사항 없이 깨끗한 상태예요." }] },
  },
  { type: "user", timestamp: at(6), isMeta: true, message: { content: "<local-command-caveat>" } },
  {
    type: "assistant",
    timestamp: at(7),
    isSidechain: true,
    message: { content: [{ type: "text", text: "subagent" }] },
  },
  {
    type: "user",
    timestamp: at(8),
    message: { content: [{ type: "text", text: "Terminal에서 보낸 메시지" }] },
  },
  {
    type: "user",
    timestamp: at(9),
    isMeta: true,
    origin: { kind: "peer", name: "lervo-b9", body: "Please canary the ADE." },
    message: { content: "Another Claude session sent a message: <cross-session-message>…" },
  },
  {
    type: "system",
    subtype: "compact_boundary",
    timestamp: at(9),
    content: "Conversation compacted",
    compactMetadata: { trigger: "auto", preTokens: 968011 },
  },
  // A slash command, as Claude Code records it: the command, the skill it loaded, and the local
  // output of a built-in command.
  {
    type: "user",
    timestamp: at(11),
    message: {
      content:
        "<command-message>dataviz</command-message>\n<command-name>/dataviz</command-name>\n<command-args>Which file holds the palette?</command-args>",
    },
  },
  {
    type: "user",
    timestamp: at(11),
    isMeta: true,
    message: { content: [{ type: "text", text: "Base directory for this skill: …" }] },
  },
  {
    type: "user",
    timestamp: at(12),
    message: {
      content:
        "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>",
    },
  },
  {
    type: "user",
    timestamp: at(12),
    message: { content: "<local-command-stdout>Compacted </local-command-stdout>" },
  },
  // A message with an image keeps the image's mark, never its bytes.
  {
    type: "user",
    timestamp: at(13),
    message: {
      content: [
        { type: "text", text: "이 화면 봐줘" },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAAfFcSJ",
          },
        },
      ],
    },
  },
  // Images sent alone carry Claude Code's placeholders as their text.
  {
    type: "user",
    timestamp: at(14),
    message: {
      content: [
        { type: "text", text: "[Image #1]" },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAAfFcSJ",
          },
        },
      ],
    },
  },
  {
    type: "user",
    timestamp: at(10),
    isCompactSummary: true,
    isVisibleInTranscriptOnly: true,
    message: { content: "This session is being continued from a previous conversation." },
  },
];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Claude Code transcripts", () => {
  it("measures and removes a session's transcript, and holds none for a session never run", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-transcript-"));
    try {
      vi.stubEnv("CLAUDE_CONFIG_DIR", configuration);
      const adapter = createClaudeHostedSessionAdapter();
      expect(await adapter.sessionRecordBytes(session)).toBeNull();
      expect(await adapter.keepsSessionRecord(session)).toBe(false);
      await adapter.removeSessionRecord(session);

      const path = claudeTranscriptPath(session, { CLAUDE_CONFIG_DIR: configuration });
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, "x".repeat(1234));
      expect(await adapter.sessionRecordBytes(session)).toBe(1234);
      expect(await adapter.keepsSessionRecord(session)).toBe(true);

      // Its subagents' transcripts and kept tool results sit in a directory named by the session,
      // which Claude Code's own cleanup leaves; another session's record beside it stays.
      const kept = join(path, "..", session.sessionId);
      await mkdir(join(kept, "subagents"), { recursive: true });
      await writeFile(join(kept, "subagents", "agent-a.jsonl"), "x");
      await mkdir(join(kept, "tool-results"), { recursive: true });
      const other = join(path, "..", "other-session");
      await mkdir(other);
      await writeFile(`${other}.jsonl`, "x");

      // The directory alone is still something to remove, though no record to resume.
      await rm(path);
      expect(await adapter.sessionRecordBytes(session)).toBeNull();
      expect(await adapter.keepsSessionRecord(session)).toBe(true);
      await writeFile(path, "x");

      await adapter.removeSessionRecord(session);
      expect(await adapter.sessionRecordBytes(session)).toBeNull();
      expect(await adapter.keepsSessionRecord(session)).toBe(false);
      await expect(stat(kept)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await stat(other)).isDirectory()).toBe(true);
      expect((await stat(`${other}.jsonl`)).size).toBe(1);
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("refuses to look for or remove a record whose session ID is not one name", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-transcript-"));
    try {
      vi.stubEnv("CLAUDE_CONFIG_DIR", configuration);
      const adapter = createClaudeHostedSessionAdapter();
      const projects = join(configuration, "projects");
      await mkdir(projects, { recursive: true });
      for (const sessionId of ["", ".", "..", "a/b"])
        for (const asked of [adapter.keepsSessionRecord, adapter.removeSessionRecord])
          await expect(asked({ ...session, sessionId })).rejects.toThrow(
            "Lervo could not find the session record",
          );
      expect((await stat(projects)).isDirectory()).toBe(true);
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("names the transcript file from the working directory and the session", () => {
    expect(claudeTranscriptPath(session, { CLAUDE_CONFIG_DIR: "/home/me/.claude" })).toBe(
      "/home/me/.claude/projects/-Users-me-orca-lervo-wt-work-3b756e/01c2ec6c-85b1-4314-8dd6-4a7ab3389659.jsonl",
    );
  });

  it("reads the conversation of both modes and skips what the conversation does not show", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-transcript-"));
    try {
      const path = claudeTranscriptPath(session, { CLAUDE_CONFIG_DIR: configuration });
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(
        path,
        [...lines.map((line) => JSON.stringify(line)), "{not json", ""].join("\n"),
      );
      const items = [];
      for await (const { resumeAfter: _resumeAfter, ...item } of readClaudeTranscript(session, {
        CLAUDE_CONFIG_DIR: configuration,
      }))
        items.push(item);
      expect(items).toEqual([
        { content: { kind: "user_message", text: "테스트" }, createdAtMs: Date.parse(at(1)) },
        {
          content: {
            kind: "tool_activity",
            name: "Bash",
            status: "succeeded",
            calls: 1,
            detail: {
              subject: { kind: "command", text: "git status" },
              preview: { format: "output", lines: ["clean"], omittedLines: 0, omittedAt: 1 },
            },
            output: "clean",
          },
          createdAtMs: Date.parse(at(4)),
        },
        {
          content: { kind: "agent_message", text: "변경 사항 없이 깨끗한 상태예요." },
          createdAtMs: Date.parse(at(5)),
        },
        {
          content: { kind: "user_message", text: "Terminal에서 보낸 메시지" },
          createdAtMs: Date.parse(at(8)),
        },
        // Another session's message shows as that session's, though the transcript marks it meta.
        {
          content: { kind: "peer_message", from: "lervo-b9", text: "Please canary the ADE." },
          createdAtMs: Date.parse(at(9)),
        },
        // A compaction shows as its notice; the summary it wrote for the model does not show.
        {
          content: {
            kind: "lervo_notice",
            code: "context_compacted",
            parameters: { trigger: "auto" },
          },
          createdAtMs: Date.parse(at(9)),
        },
        // A slash command reads as typed; what it loaded and printed does not show.
        {
          content: { kind: "user_message", text: "/dataviz Which file holds the palette?" },
          createdAtMs: Date.parse(at(11)),
        },
        { content: { kind: "user_message", text: "/compact" }, createdAtMs: Date.parse(at(12)) },
        {
          content: {
            kind: "user_message",
            text: "이 화면 봐줘",
            images: [
              {
                mediaType: "image/png",
                width: 2,
                height: 1,
                imageId: "535576c2c306112bc2ee4680abf9b52d6e29cf98b0324f0a11c60a4f12be9e36",
              },
            ],
          },
          createdAtMs: Date.parse(at(13)),
        },
        {
          content: {
            kind: "user_message",
            text: "",
            images: [
              {
                mediaType: "image/png",
                width: 2,
                height: 1,
                imageId: "535576c2c306112bc2ee4680abf9b52d6e29cf98b0324f0a11c60a4f12be9e36",
              },
            ],
          },
          createdAtMs: Date.parse(at(14)),
        },
      ]);
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("marks each message that ended an answer, and the one a turn ended with once its Stop hooks let it end", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-transcript-"));
    try {
      const path = claudeTranscriptPath(session, { CLAUDE_CONFIG_DIR: configuration });
      await mkdir(join(path, ".."), { recursive: true });
      const said = (second: number, stop: string, value: string) => ({
        type: "assistant",
        timestamp: at(second),
        message: { stop_reason: stop, content: [{ type: "text", text: value }] },
      });
      // Claude Code lists a hook that merely failed among the errors too, and names its index.
      const hooks = (second: number, hookErrors: string[], failed: number[] | null = []) => ({
        type: "system",
        subtype: "stop_hook_summary",
        timestamp: at(second),
        hookErrors,
        ...(failed === null ? {} : { failedHookErrorIndexes: failed }),
        preventedContinuation: false,
      });
      const turns = [
        { type: "user", timestamp: at(1), message: { role: "user", content: "Run the tests." } },
        // Claude Code writes a message's stop reason on each of its lines.
        said(2, "tool_use", "Running them now."),
        {
          type: "assistant",
          timestamp: at(3),
          message: { stop_reason: "end_turn", content: [{ type: "thinking", thinking: "…" }] },
        },
        said(4, "end_turn", "All 12 tests pass."),
        // A Stop hook sends the agent on: the message did not end the turn.
        {
          type: "user",
          timestamp: at(5),
          isMeta: true,
          message: { content: "Stop hook feedback" },
        },
        hooks(5, ["Cannot find module", "Record the workstream first."], [0]),
        said(6, "end_turn", "Recorded. All 12 tests pass."),
        { type: "attachment", timestamp: at(7), attachment: { type: "hook_success" } },
        hooks(7, []),
        { type: "user", timestamp: at(8), message: { role: "user", content: "Thanks." } },
        // The model stopped, and the transcript ends before the hooks' line.
        said(9, "end_turn", "You are welcome."),
        { type: "user", timestamp: at(10), message: { role: "user", content: "And now?" } },
        // A hook that failed held nothing: the turn ended here.
        said(11, "end_turn", "All is quiet."),
        hooks(12, ["Cannot find module"], [0]),
        { type: "user", timestamp: at(13), message: { role: "user", content: "Again?" } },
        // Errors with no index of the failed ones do not say whether one held the turn.
        said(14, "end_turn", "Still quiet."),
        hooks(15, ["Cannot find module"], null),
      ];
      await writeFile(path, turns.map((line) => JSON.stringify(line)).join("\n"));
      const items = [];
      for await (const { resumeAfter: _resumeAfter, ...item } of readClaudeTranscript(session, {
        CLAUDE_CONFIG_DIR: configuration,
      }))
        items.push(item);
      const agent = (second: number, text: string) => ({
        content: { kind: "agent_message", text },
        createdAtMs: Date.parse(at(second)),
      });
      expect(items).toEqual([
        {
          content: { kind: "user_message", text: "Run the tests." },
          createdAtMs: Date.parse(at(1)),
        },
        agent(2, "Running them now."),
        // Each message the model stopped with ended an answer, held by a hook or not (pli_f04ac257).
        { ...agent(4, "All 12 tests pass."), endsAnswer: true, answerHeld: true },
        { ...agent(6, "Recorded. All 12 tests pass."), endsAnswer: true, endsTurn: true },
        { content: { kind: "user_message", text: "Thanks." }, createdAtMs: Date.parse(at(8)) },
        { ...agent(9, "You are welcome."), endsAnswer: true },
        { content: { kind: "user_message", text: "And now?" }, createdAtMs: Date.parse(at(10)) },
        { ...agent(11, "All is quiet."), endsAnswer: true, endsTurn: true },
        { content: { kind: "user_message", text: "Again?" }, createdAtMs: Date.parse(at(13)) },
        { ...agent(14, "Still quiet."), endsAnswer: true },
      ]);
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("reads a message sent while a turn ran, which Claude Code keeps only as a queued command", async () => {
    const queued = (second: number, attachment: Record<string, unknown>) => ({
      type: "attachment",
      timestamp: at(second),
      attachment: { type: "queued_command", ...attachment },
    });
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-transcript-"));
    try {
      const path = claudeTranscriptPath(session, { CLAUDE_CONFIG_DIR: configuration });
      await mkdir(join(path, ".."), { recursive: true });
      const written = [
        queued(1, { commandMode: "prompt", prompt: "@Bora pli_32c5a706 닫아" }),
        queued(2, { commandMode: "prompt", prompt: [{ type: "text", text: "이것도 봐 주세요" }] }),
        // Claude Code's own: a background task's notification, by mode or by origin.
        queued(3, { commandMode: "task-notification", prompt: "<task-notification>" }),
        queued(4, {
          commandMode: "prompt",
          origin: { kind: "task-notification", producer: "session-task" },
          prompt: "<task-notification>",
        }),
        { type: "attachment", timestamp: at(5), attachment: { type: "hook_success" } },
      ];
      await writeFile(path, written.map((line) => JSON.stringify(line)).join("\n"));
      const items = [];
      // Only which messages the read gives counts here, not where a later read may resume.
      for await (const { resumeAfter: _resumeAfter, ...item } of readClaudeTranscript(session, {
        CLAUDE_CONFIG_DIR: configuration,
      }))
        items.push(item);
      expect(items).toEqual([
        {
          content: { kind: "user_message", text: "@Bora pli_32c5a706 닫아" },
          createdAtMs: Date.parse(at(1)),
        },
        {
          content: { kind: "user_message", text: "이것도 봐 주세요" },
          createdAtMs: Date.parse(at(2)),
        },
      ]);
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("reads nothing when Claude Code kept no transcript", async () => {
    const items = [];
    for await (const item of readClaudeTranscript(session, { CLAUDE_CONFIG_DIR: "/nonexistent" }))
      items.push(item);
    expect(items).toEqual([]);
  });

  it("does not read a transcript it cannot open as an empty one", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-unopened-"));
    const file = join(configuration, "file");
    await writeFile(file, "");
    try {
      const items = readClaudeTranscript(session, { CLAUDE_CONFIG_DIR: file });
      await expect(items.next()).rejects.toMatchObject({ code: "ENOTDIR" });
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("keeps an enclosing session's markers away from hosted sessions", () => {
    const launch = createClaudeHostedSessionAdapter("/opt/claude").prepareLaunch({
      sessionId: session.sessionId,
      mode: "cli",
      workingDirectory: session.workingDirectory,
      start: { kind: "resume" },
    });
    expect(launch.environmentRemove).toEqual(CLAUDE_SESSION_MARKERS);
    expect(launch.environmentRemove).toContain("CLAUDE_CODE_CHILD_SESSION");
    expect(launch.environmentRemove).not.toContain("CLAUDE_CODE_USE_BEDROCK");
  });

  it("turns auto memory off in hosted sessions only, so owner rules reach Lervo", () => {
    const adapter = createClaudeHostedSessionAdapter("/opt/claude");
    for (const mode of ["native", "cli"] as const) {
      const launch = adapter.prepareLaunch({
        sessionId: session.sessionId,
        mode,
        workingDirectory: session.workingDirectory,
        start: { kind: "resume" },
      });
      expect(launch.environment).toEqual({
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
      });
      // The launch never rewrites the owner's settings: only the session's own hooks file.
      expect(launch.settingsFile).toBeNull();
      expect(launch.environmentRemove).not.toContain("CLAUDE_CODE_DISABLE_AUTO_MEMORY");
    }
  });
});

describe("Claude Code transcripts with questions", () => {
  it("reads no line for a call that only waits for the agent's background work", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-yield-"));
    try {
      const path = claudeTranscriptPath(session, { CLAUDE_CONFIG_DIR: configuration });
      await mkdir(join(path, ".."), { recursive: true });
      const wait = "The wait has ended. The line after this result says why.";
      await writeFile(
        path,
        [
          {
            type: "assistant",
            timestamp: at(1),
            message: {
              content: [
                { type: "text", text: "2 of 6 done." },
                { type: "tool_use", id: "toolu_wait", name: "Yield", input: {} },
              ],
            },
          },
          {
            type: "user",
            timestamp: at(2),
            message: {
              content: [{ type: "tool_result", tool_use_id: "toolu_wait", content: wait }],
            },
            toolUseResult: { content: wait, eventCount: 0, remainingWakeCount: 0 },
          },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );
      const items = [];
      for await (const item of readClaudeTranscript(session, { CLAUDE_CONFIG_DIR: configuration }))
        items.push(item.content);
      expect(items).toEqual([{ kind: "agent_message", text: "2 of 6 done." }]);
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("reads an AskUserQuestion call as the question and its answers as the person's message", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-questions-"));
    try {
      const path = claudeTranscriptPath(session, { CLAUDE_CONFIG_DIR: configuration });
      await mkdir(join(path, ".."), { recursive: true });
      const asked = {
        questions: [
          {
            question: "Which layout?",
            header: "Layout",
            multiSelect: false,
            options: [
              { label: "Grid", description: "" },
              { label: "List", description: "" },
            ],
          },
        ],
      };
      await writeFile(
        path,
        [
          {
            type: "assistant",
            timestamp: "2026-11-27T00:00:01.000Z",
            message: {
              content: [
                { type: "tool_use", id: "toolu_ask", name: "AskUserQuestion", input: asked },
              ],
            },
          },
          {
            type: "user",
            timestamp: "2026-11-27T00:00:02.000Z",
            message: {
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "toolu_ask",
                  content: 'Your questions have been answered: "Which layout?"="Grid".',
                },
              ],
            },
            toolUseResult: { ...asked, answers: { "Which layout?": "Grid" } },
          },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );
      const items = [];
      for await (const item of readClaudeTranscript(session, { CLAUDE_CONFIG_DIR: configuration }))
        items.push(item.content);
      expect(items).toEqual([
        { kind: "question", text: "Which layout?" },
        { kind: "user_message", text: "Grid" },
      ]);
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });
});
