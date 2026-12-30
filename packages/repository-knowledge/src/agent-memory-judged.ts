/**
 * Lessons about work someone else judged: what a review or a taker sent back (ADR-0885), then what a
 * check failed on (ADR-0896). They reach an agent only on the files they are about, before its other
 * entries there.
 */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";
import { agentMemoryWrittenAt } from "./agent-memory-rewrite.js";
import { isFailedCheckLesson } from "./agent-memory-failed-check.js";
import { isSentBackLesson } from "./agent-memory-sent-back.js";

/** In the order they are delivered: a person's or an agent's judgment before a machine's. */
const JUDGED = [isSentBackLesson, isFailedCheckLesson] as const;

/** Whether the entry is a lesson from a judgment of its agent's work. */
export function isJudgedLesson(entry: AgentMemoryEntry): boolean {
  return JUDGED.some((is) => is(entry));
}

/** Judged lessons first, by kind, the newest first and one judgment's parts in order; then the rest. */
export function judgedFirst<Stored extends { readonly entry: AgentMemoryEntry }>(
  entries: readonly Stored[],
): Stored[] {
  const lessons = JUDGED.flatMap((is) =>
    entries
      .filter(({ entry }) => is(entry))
      .sort(
        ({ entry: left }, { entry: right }) =>
          Date.parse(agentMemoryWrittenAt(right)) - Date.parse(agentMemoryWrittenAt(left)) ||
          (left.subject < right.subject ? -1 : 1),
      ),
  );
  return [...lessons, ...entries.filter(({ entry }) => !isJudgedLesson(entry))];
}
