/** What Lervo writes on an agent's memory entry without a change to a word its agent wrote. */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";

/** When the entry's words were written; Lervo's own marks on it do not move that. */
export function agentMemoryWrittenAt(
  entry: Pick<AgentMemoryEntry, "recordedAt" | "writtenAt">,
): string {
  return entry.writtenAt ?? entry.recordedAt;
}

/**
 * The next version of `entry` with only Lervo's own marks changed: a hold, a rest, or an outdated
 * part. It keeps when the words were written, so what they rest on is still compared with that time.
 */
export function agentMemoryRemarked(
  entry: AgentMemoryEntry,
  marks: Partial<Pick<AgentMemoryEntry, "heldAgainstCanon" | "dormant" | "outdatedPart">>,
  at: string,
): AgentMemoryEntry {
  return { ...entry, ...marks, writtenAt: agentMemoryWrittenAt(entry), recordedAt: at };
}
