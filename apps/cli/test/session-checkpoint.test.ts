import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  markSessionCheckpointEnded,
  readSessionCheckpoints,
  type SessionCheckpoint,
  writeSessionCheckpoint,
} from "../src/session-checkpoint.js";
import {
  CHECKPOINT_TAIL_BYTES,
  claudeTranscriptTail,
  enrichSessionCheckpoint,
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

/** The checkpoint a hook writes: no transcript read, only the provider's own last message. */
async function hookCheckpoint(
  directory: string,
  over: Partial<SessionCheckpoint> = {},
): Promise<SessionCheckpoint> {
  const checkpoint: SessionCheckpoint = {
    schemaVersion: 1,
    provider: "claude",
    sessionId: "s-1",
    agentId: "agt_juno",
    worktree: "/work/juno",
    at: at(8),
    trigger: "pre_compact",
    lastMessage: null,
    commands: [],
    background: [],
    records: [],
    ...over,
  };
  await writeSessionCheckpoint(checkpoint, directory);
  return checkpoint;
}

describe("a session checkpoint (ADR-0726 decision 0)", () => {
  it("is completed from the transcript: last message, commands with status, background starts, records", async () => {
    const { path, checkpoints } = await transcript([
      tool("t1", "git push -q origin juno/memory", 1),
      result("t1", "pushed", 2),
      tool("t2", "gh pr checks 1230 --watch", 3),
      result("t2", "Command running in background with ID: bx1. Output is being written to …", 4),
      tool("t3", "lervo work done pli_0123456789abcdef01234567 --commit abc", 5),
      result("t3", "refused", 6, true),
      said("CI를 지켜보는 중입니다. 통과하면 머지합니다.", 7),
    ]);
    await hookCheckpoint(checkpoints);
    const completed = await enrichSessionCheckpoint({
      sessionId: "s-1",
      transcriptPath: path,
      directory: checkpoints,
    });
    expect(completed).toMatchObject({
      lastMessage: "CI를 지켜보는 중입니다. 통과하면 머지합니다.",
      commands: [
        { text: "git push -q origin juno/memory", status: "succeeded" },
        { text: "gh pr checks 1230 --watch", status: "succeeded" },
        { text: "lervo work done pli_0123456789abcdef01234567 --commit abc", status: "failed" },
      ],
      background: ["gh pr checks 1230 --watch"],
      records: ["pli_0123456789abcdef01234567"],
      trigger: "pre_compact",
      agentId: "agt_juno",
    });
    expect(await readSessionCheckpoints(checkpoints)).toEqual([completed]);
  });

  it("reads only the transcript's tail, however long the session", async () => {
    const { path, checkpoints } = await transcript([said("the last step", 9)], 4_000);
    await hookCheckpoint(checkpoints);
    const completed = await enrichSessionCheckpoint({
      sessionId: "s-1",
      transcriptPath: path,
      directory: checkpoints,
    });
    expect(4_000 * 200).toBeGreaterThan(CHECKPOINT_TAIL_BYTES);
    expect(completed?.lastMessage).toBe("the last step");
  });

  it("keeps the hook's last message over the transcript's, and lets SessionEnd mark the session ended", async () => {
    const { path, checkpoints } = await transcript([said("A", 1)]);
    await hookCheckpoint(checkpoints, { trigger: "stop", lastMessage: "B" });
    expect(
      (
        await enrichSessionCheckpoint({
          sessionId: "s-1",
          transcriptPath: path,
          directory: checkpoints,
        })
      )?.lastMessage,
    ).toBe("B");
    expect(await markSessionCheckpointEnded("claude", "s-1", at(9), checkpoints)).toBe(true);
    expect((await readSessionCheckpoints(checkpoints))[0]).toMatchObject({ endedAt: at(9) });
    expect(await markSessionCheckpointEnded("claude", "s-none", at(9), checkpoints)).toBe(false);
  });

  it("changes nothing for a session with no checkpoint, or a transcript outside the boundary", async () => {
    const { path, checkpoints } = await transcript([said("A", 1)]);
    expect(
      await enrichSessionCheckpoint({
        sessionId: "s-none",
        transcriptPath: path,
        directory: checkpoints,
      }),
    ).toBeNull();
    const written = await hookCheckpoint(checkpoints, { lastMessage: "kept" });
    await expect(
      enrichSessionCheckpoint({
        sessionId: "s-1",
        transcriptPath: "/not/a/transcript.jsonl",
        directory: checkpoints,
      }),
    ).rejects.toThrow();
    expect(await readSessionCheckpoints(checkpoints)).toEqual([written]);
  });

  it("keeps an endedAt that SessionEnd wrote while it parsed", async () => {
    const { path, checkpoints } = await transcript([said("A", 1)]);
    await hookCheckpoint(checkpoints, { trigger: "stop", lastMessage: "B" });
    const completed = await enrichSessionCheckpoint({
      sessionId: "s-1",
      transcriptPath: path,
      directory: checkpoints,
      readTranscript: async (at) => {
        await markSessionCheckpointEnded("claude", "s-1", "2026-12-06T00:00:10.000Z", checkpoints);
        return claudeTranscriptTail(at);
      },
    });
    expect(completed).toMatchObject({ endedAt: "2026-12-06T00:00:10.000Z", lastMessage: "B" });
    expect((await readSessionCheckpoints(checkpoints))[0]).toMatchObject({
      endedAt: "2026-12-06T00:00:10.000Z",
    });
  });

  it("never overwrites a newer checkpoint written while it parsed", async () => {
    const { path, checkpoints } = await transcript([said("A", 1)]);
    await hookCheckpoint(checkpoints, { trigger: "stop", lastMessage: "first" });
    const newer = {
      schemaVersion: 1 as const,
      provider: "claude" as const,
      sessionId: "s-1",
      agentId: "agt_juno",
      worktree: "/work/juno",
      at: at(20),
      trigger: "stop" as const,
      lastMessage: "second",
      commands: [],
      background: [],
      records: [],
    };
    expect(
      await enrichSessionCheckpoint({
        sessionId: "s-1",
        transcriptPath: path,
        directory: checkpoints,
        readTranscript: async (tail) => {
          await writeSessionCheckpoint(newer, checkpoints);
          return claudeTranscriptTail(tail);
        },
      }),
    ).toBeNull();
    expect(await readSessionCheckpoints(checkpoints)).toEqual([newer]);
  });
});
