import { lstat, opendir } from "node:fs/promises";
import { resolve } from "node:path";

import type { TranscriptActivityStrategy } from "@lervo/adapter-contract";
import { claudeTranscriptActivityStrategy } from "@lervo/adapter-claude/transcript-activity";
import { codexTranscriptActivityStrategy } from "@lervo/adapter-codex";

/**
 * Entries read from one activity directory. The directory belongs to the session, not the turn,
 * and Claude writes two files per subagent, so it grows over a session's life; sessions on the
 * Mac held up to 652 entries on 2026-11-29. Each entry costs one `lstat`.
 */
export const MAXIMUM_ACTIVITY_DIRECTORY_ENTRIES = 4096;

function transcriptActivityStrategy(provider: "codex" | "claude"): TranscriptActivityStrategy {
  return provider === "claude" ? claudeTranscriptActivityStrategy : codexTranscriptActivityStrategy;
}

async function modifiedAt(path: string): Promise<number | null> {
  const stats = await lstat(path).catch(() => null);
  return stats?.isFile() ? stats.mtimeMs : null;
}

/**
 * The newest write among a directory's files; null when it does not exist. Past the bound, the
 * directory's own modification time stands in: it moves whenever a new subagent file is created,
 * and the caller compares it with the main transcript's. An unreadable directory is Infinity,
 * because nothing rules out a write now.
 */
async function newestWrite(directory: string): Promise<number | null> {
  let newest: number | null = null;
  let count = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (++count > MAXIMUM_ACTIVITY_DIRECTORY_ENTRIES) {
        const stats = await lstat(directory).catch(() => null);
        return stats?.isDirectory() ? stats.mtimeMs : Number.POSITIVE_INFINITY;
      }
      if (!entry.isFile()) continue;
      const written = await modifiedAt(resolve(directory, entry.name));
      if (written !== null && (newest === null || written > newest)) newest = written;
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : Number.POSITIVE_INFINITY;
  }
  return newest;
}

/**
 * ADR-0675: the latest write of a session's transcript or of the files its provider writes beside
 * it while a turn runs, such as a delegated subagent's transcript. Reads modification times only.
 */
export async function latestTranscriptActivity(
  provider: "codex" | "claude",
  transcriptPath: string,
): Promise<number | null> {
  const writes = await Promise.all([
    modifiedAt(transcriptPath),
    ...transcriptActivityStrategy(provider).activityDirectories(transcriptPath).map(newestWrite),
  ]);
  return writes.reduce<number | null>(
    (latest, write) => (write !== null && (latest === null || write > latest) ? write : latest),
    null,
  );
}
