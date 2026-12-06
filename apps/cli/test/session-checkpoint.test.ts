import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { lervoEnvelope } from "../src/room-envelope.js";
import { markSessionCheckpointEnded, readSessionCheckpoints } from "../src/session-checkpoint.js";
import {
  CHECKPOINT_TAIL_BYTES,
  captureSessionCheckpoint,
} from "../src/session-checkpoint-capture.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const at = (second: number) => new Date(Date.UTC(2026, 11, 6, 0, 0, second)).toISOString();
const tool = (id: string, command: string, second: number) => ({
  type: "assistant",
  timestamp: at(second),
  message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
});
const result = (id: string, content: string, second: number, error = false) => ({
  type: "user",
  timestamp: at(second),
  message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: error }] },
});
const said = (text: string, second: number) => ({
  type: "assistant",
  timestamp: at(second),
  message: { content: [{ type: "text", text }] },
});

/** A Claude transcript under a temporary `CLAUDE_CONFIG_DIR`, as Claude Code writes it. */
async function transcript(lines: readonly unknown[], padding = 0) {
  const root = await mkdtemp(join(tmpdir(), "lervo-checkpoint-"));
  roots.push(root);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude"));
  const directory = join(root, "claude", "projects", "repo");
  await mkdir(directory, { recursive: true });
  const path = join(directory, "session.jsonl");
  const filler = Array.from({ length: padding }, (_, index) =>
    JSON.stringify(said(`earlier ${index} ${"x".repeat(200)}`, 0)),
  );
  await writeFile(
    path,
    [...filler, ...lines.map((line) => JSON.stringify(line))].join("\n") + "\n",
  );
  return { root, path, checkpoints: join(root, "checkpoints") };
}

describe("a session checkpoint (ADR-0726 decision 0)", () => {
  it("keeps the last message, the last commands with their status, background starts, and records", async () => {
    const { path, checkpoints } = await transcript([
      tool("t1", "git push -q origin juno/memory", 1),
      result("t1", "pushed", 2),
      tool("t2", "gh pr checks 1230 --watch", 3),
      result("t2", "Command running in background with ID: bx1. Output is being written to …", 4),
      tool("t3", "lervo work done pli_0123456789abcdef01234567 --commit abc", 5),
      result("t3", "refused", 6, true),
      said("CI를 지켜보는 중입니다. 통과하면 머지합니다.", 7),
    ]);
    const written = await captureSessionCheckpoint({
      provider: "claude",
      sessionId: "s-1",
      agentId: "agt_juno",
      worktree: "/work/juno",
      trigger: "pre_compact",
      transcriptPath: path,
      now: new Date(at(8)),
      directory: checkpoints,
    });
    expect(written).toMatchObject({
      lastMessage: "CI를 지켜보는 중입니다. 통과하면 머지합니다.",
      commands: [
        { text: "git push -q origin juno/memory", status: "succeeded" },
        { text: "gh pr checks 1230 --watch", status: "succeeded" },
        { text: "lervo work done pli_0123456789abcdef01234567 --commit abc", status: "failed" },
      ],
      background: ["gh pr checks 1230 --watch"],
      records: ["pli_0123456789abcdef01234567"],
      trigger: "pre_compact",
    });
    expect(await readSessionCheckpoints(checkpoints)).toEqual([written]);
  });

  it("reads only the transcript's tail, however long the session", async () => {
    const { path, checkpoints } = await transcript([said("the last step", 9)], 4_000);
    const written = await captureSessionCheckpoint({
      provider: "claude",
      sessionId: "s-2",
      agentId: null,
      worktree: "/work",
      trigger: "stop",
      transcriptPath: path,
      directory: checkpoints,
    });
    expect(4_000 * 200).toBeGreaterThan(CHECKPOINT_TAIL_BYTES);
    expect(written.lastMessage).toBe("the last step");
  });

  it("overwrites one checkpoint per session and keeps the hook's message when the transcript is unreadable", async () => {
    const { checkpoints } = await transcript([]);
    const base = {
      provider: "claude" as const,
      sessionId: "s-3",
      agentId: "agt_juno",
      worktree: "/work",
      directory: checkpoints,
    };
    await captureSessionCheckpoint({ ...base, trigger: "stop", lastAssistantMessage: "first" });
    await captureSessionCheckpoint({
      ...base,
      trigger: "stop",
      transcriptPath: "/not/a/transcript.jsonl",
      lastAssistantMessage: "second",
    });
    const found = await readSessionCheckpoints(checkpoints);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ lastMessage: "second", commands: [] });
  });

  it("keeps the hook's last message over the transcript's, and lets SessionEnd mark the session ended", async () => {
    const { path, checkpoints } = await transcript([said("A", 1)]);
    const written = await captureSessionCheckpoint({
      provider: "claude",
      sessionId: "s-4",
      agentId: "agt_juno",
      worktree: "/work",
      trigger: "stop",
      transcriptPath: path,
      lastAssistantMessage: "B",
      directory: checkpoints,
    });
    expect(written.lastMessage).toBe("B");
    expect(await markSessionCheckpointEnded("claude", "s-4", at(9), checkpoints)).toBe(true);
    expect((await readSessionCheckpoints(checkpoints))[0]).toMatchObject({ endedAt: at(9) });
    expect(await markSessionCheckpointEnded("claude", "s-none", at(9), checkpoints)).toBe(false);
  });

  it("notes the conversation's language from the newest message the session received", async () => {
    const korean = await transcript([
      { type: "user", timestamp: at(1), message: { role: "user", content: "Deploy it." } },
      {
        type: "user",
        timestamp: at(2),
        message: {
          role: "user",
          content:
            "[Lervo room] From Yuna (Product Owner):\n@Juno, 되살아나는 블록이 대화 언어를 따르게 해 주세요.",
        },
      },
      said("Working on it.", 3),
    ]);
    const base = {
      provider: "claude" as const,
      agentId: null,
      worktree: "/w",
      trigger: "stop" as const,
    };
    expect(
      await captureSessionCheckpoint({
        ...base,
        sessionId: "s-ko",
        transcriptPath: korean.path,
        directory: korean.checkpoints,
      }),
    ).toMatchObject({ language: "ko" });
    const english = await transcript([
      { type: "user", timestamp: at(1), message: { role: "user", content: "Please merge #1230." } },
    ]);
    expect(
      await captureSessionCheckpoint({
        ...base,
        sessionId: "s-en",
        transcriptPath: english.path,
        directory: english.checkpoints,
      }),
    ).toMatchObject({ language: "en" });
  });

  it("does not let Lervo's own English notices set the language (rule_c57d6e8b)", async () => {
    const notice = lervoEnvelope("Lervo", "Lervo gives you this work again.");
    const user = (content: string, second: number) => ({
      type: "user",
      timestamp: at(second),
      message: { role: "user", content },
    });
    // A Korean room message, then Lervo's notice as the newest message the session received.
    const korean = await transcript([
      user("[Lervo room] From Yuna (Product Owner):\n@Juno, 머지까지 이어서 해 주세요.", 1),
      user(notice, 2),
    ]);
    const base = {
      provider: "claude" as const,
      sessionId: "s-notice",
      agentId: null,
      worktree: "/w",
      trigger: "stop" as const,
      directory: korean.checkpoints,
    };
    expect(await captureSessionCheckpoint({ ...base, transcriptPath: korean.path })).toMatchObject({
      language: "ko",
    });
    // A later tail that holds only Lervo's notice keeps the language the session noted before.
    const onlyNotice = await transcript([user(notice, 3)]);
    expect(
      await captureSessionCheckpoint({ ...base, transcriptPath: onlyNotice.path }),
    ).toMatchObject({ language: "ko" });
  });

  it("keeps the session's language through a long turn whose tail holds no received message", async () => {
    const { checkpoints } = await transcript([]);
    const base = {
      provider: "claude" as const,
      sessionId: "s-long",
      agentId: null,
      worktree: "/w",
      directory: checkpoints,
    };
    const korean = await transcript([
      {
        type: "user",
        timestamp: at(1),
        message: { role: "user", content: "이 PR을 머지까지 이어서 맡아 주세요." },
      },
    ]);
    await captureSessionCheckpoint({
      ...base,
      trigger: "stop",
      transcriptPath: korean.path,
      directory: checkpoints,
    });
    // The turn then fills the context with its own messages and commands only, and compacts.
    const busy = await transcript([
      said("Running the checks.", 2),
      tool("t9", "pnpm test", 3),
      result("t9", "ok", 4),
    ]);
    expect(
      await captureSessionCheckpoint({
        ...base,
        trigger: "pre_compact",
        transcriptPath: busy.path,
      }),
    ).toMatchObject({ language: "ko", lastMessage: "Running the checks." });
  });

  it("drops a language this release has no words for, so the block still comes in English", async () => {
    const { checkpoints } = await transcript([]);
    const file = join(checkpoints, "claude-s-ja.json");
    await mkdir(checkpoints, { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        schemaVersion: 1,
        provider: "claude",
        sessionId: "s-ja",
        agentId: null,
        worktree: "/w",
        at: at(1),
        trigger: "stop",
        lastMessage: "x",
        commands: [],
        background: [],
        records: [],
        language: "ja",
      }),
      { mode: 0o600 },
    );
    const [read] = await readSessionCheckpoints(checkpoints);
    expect(read).toBeDefined();
    expect(read!.language).toBeUndefined();
  });
});
