// Completes a session's checkpoint from its transcript (ADR-0726 decision 0). The hook writes the
// checkpoint and starts this in the full CLI, detached: transcript parsing belongs to the full CLI
// or the resident, never to the hook runtime (ADR-0542). It reads only the transcript's tail,
// through the provider's own transcript boundary, and decodes it the way the ADE does.
import { ClaudeTranscriptDecoder } from "@lervo/adapter-claude";
import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { openProviderTranscript } from "@lervo/repository-knowledge-runtime";

import {
  checkpointFromTranscript,
  readSessionCheckpoint,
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

/**
 * Fills the session's checkpoint with what its transcript's tail shows: the last commands, the
 * background starts, the records named, and the last message when the hook gave none. Null when
 * the session has no checkpoint yet; the checkpoint is left as the hook wrote it when the
 * transcript cannot be read.
 */
export async function enrichSessionCheckpoint(input: {
  readonly sessionId: string;
  readonly transcriptPath: string;
  readonly directory?: string;
}): Promise<SessionCheckpoint | null> {
  const directory = input.directory ?? sessionCheckpointDirectory();
  const written = await readSessionCheckpoint("claude", input.sessionId, directory);
  if (written === null) return null;
  const found = checkpointFromTranscript(await claudeTranscriptTail(input.transcriptPath));
  const checkpoint: SessionCheckpoint = {
    ...written,
    commands: found.commands,
    background: found.background,
    records: found.records,
    // The hook's own last message is the turn's last word; the transcript may not hold it yet.
    lastMessage: written.lastMessage ?? found.lastMessage,
  };
  await writeSessionCheckpoint(checkpoint, directory);
  return checkpoint;
}
