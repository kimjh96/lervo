// Takes a session's checkpoint at `PreCompact` and at `Stop` (ADR-0726 decision 0). It reads only
// the transcript's tail, through the provider's own transcript boundary, and decodes it the way the
// ADE does; nothing waits on it, and a failure leaves the previous checkpoint in place.
import { ClaudeTranscriptDecoder } from "@lervo/adapter-claude";
import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { openProviderTranscript } from "@lervo/repository-knowledge-runtime";

import {
  CHECKPOINT_MESSAGE_CHARACTERS,
  checkpointFromTranscript,
  readSessionCheckpoints,
  type SessionCheckpoint,
  sessionCheckpointDirectory,
  writeSessionCheckpoint,
} from "./session-checkpoint.js";

/** The tail read for a checkpoint: enough for the last turns, bounded however long the session. */
export const CHECKPOINT_TAIL_BYTES = 512 * 1024;

/** The decoded items of the transcript's last `CHECKPOINT_TAIL_BYTES`, oldest first. */
export async function claudeTranscriptTail(path: string): Promise<HostedTranscriptItem[]> {
  const handle = await openProviderTranscript("claude", path);
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - CHECKPOINT_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    // A cut first line is part of an earlier record, not a record.
    if (start > 0) lines.shift();
    const decoder = new ClaudeTranscriptDecoder();
    const items: HostedTranscriptItem[] = [];
    for (const line of lines) if (line.trim() !== "") items.push(...decoder.line(line));
    items.push(...decoder.end());
    return items;
  } finally {
    await handle.close();
  }
}

export interface CheckpointCaptureInput {
  readonly provider: SessionCheckpoint["provider"];
  readonly sessionId: string;
  readonly agentId: string | null;
  readonly worktree: string;
  readonly trigger: SessionCheckpoint["trigger"];
  readonly transcriptPath?: string;
  /** The provider's own last message of the turn (`Stop`), preferred to the transcript's. */
  readonly lastAssistantMessage?: string;
  readonly now?: Date;
  readonly directory?: string;
}

/**
 * Writes the session's checkpoint. A Claude transcript gives the commands, background starts,
 * and, when the hook gave none, the last message; a Codex session, whose transcript Lervo does
 * not decode here, keeps the last message the hook gave. Returns what was written.
 */
export async function captureSessionCheckpoint(
  input: CheckpointCaptureInput,
): Promise<SessionCheckpoint> {
  const items =
    input.provider === "claude" && input.transcriptPath !== undefined
      ? await claudeTranscriptTail(input.transcriptPath).catch(() => [])
      : [];
  const found = checkpointFromTranscript(items);
  const directory = input.directory ?? sessionCheckpointDirectory();
  // A tail with only Lervo's notices keeps the language the session's last checkpoint noted.
  const language =
    found.language ??
    (await readSessionCheckpoints(directory)).find(
      (earlier) => earlier.provider === input.provider && earlier.sessionId === input.sessionId,
    )?.language;
  const hookMessage = input.lastAssistantMessage?.trim();
  const checkpoint: SessionCheckpoint = {
    schemaVersion: 1,
    provider: input.provider,
    sessionId: input.sessionId,
    agentId: input.agentId,
    worktree: input.worktree,
    at: (input.now ?? new Date()).toISOString(),
    trigger: input.trigger,
    ...found,
    ...(language === undefined ? {} : { language }),
    // The hook's own last message is the turn's last word; the transcript may not hold it yet.
    lastMessage:
      hookMessage === undefined || hookMessage === ""
        ? found.lastMessage
        : [...hookMessage].slice(0, CHECKPOINT_MESSAGE_CHARACTERS).join(""),
  };
  await writeSessionCheckpoint(checkpoint, directory);
  return checkpoint;
}
