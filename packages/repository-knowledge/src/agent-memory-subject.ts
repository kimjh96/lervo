/**
 * Who named an agent memory entry's subject (pli_f9f933ad, #1381). Lervo names a lesson's subject
 * from its paths when the agent names none; every other subject is a topic the agent named. Only a
 * subject Lervo named from paths can be joined by paths alone: an entry's paths, often globs over a
 * whole package, say where it is delivered, not that a new text on those files is about the same
 * thing.
 */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";

/** The subject Lervo names from paths: their longest common directory, or the first one's. */
export function agentMemoryPathsSubject(paths: readonly string[]): string {
  const parts = paths.map((path) => path.split("/").slice(0, -1));
  const first = parts[0] ?? [];
  let length = 0;
  while (
    length < first.length &&
    parts.every((part) => part[length] === first[length] && part.length > length)
  )
    length += 1;
  return length === 0 ? first.join("/") || "." : first.slice(0, length).join("/");
}

/**
 * Whether an item whose entries predate `subjectFrom` had its subject named by Lervo, judged from
 * its first version: an agent's own record on the subject its paths name. Nothing else wrote a
 * subject from paths. A pathless record names ".", which no subject is. An agent that typed such a
 * subject itself is taken as Lervo, which joins by paths exactly as before the field existed.
 */
export function agentMemorySubjectWasFromPaths(first: AgentMemoryEntry): boolean {
  return (
    first.level === "agent" &&
    first.source.origin === "agent_record" &&
    first.subject === agentMemoryPathsSubject(first.scope.paths)
  );
}
