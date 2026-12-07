/**
 * Agent memory subjects: what a subject key is, the one Lervo names from a lesson's paths, and who
 * named an entry's subject (pli_f9f933ad, #1381). Lervo names a lesson's subject from its paths when
 * the agent names none; every other subject is a topic the agent named. Only a subject Lervo named
 * from paths can be joined by paths alone: an entry's paths, often globs over a whole package, say
 * where it is delivered, not that a new text on those files is about the same thing.
 */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";

const SUBJECT = /^[a-z0-9][a-z0-9._/-]{0,79}$/u;

/** Whether `subject` is a subject key: short, lowercase, starting with a letter or a digit. */
export function agentMemorySubjectIsKey(subject: string): boolean {
  return SUBJECT.test(subject);
}

/** A path's directory as far as a subject key spells it; none for a file at the root or `.changes`. */
function keyDirectory(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  let length = parts.length;
  while (length > 0 && !agentMemorySubjectIsKey(parts.slice(0, length).join("/"))) length -= 1;
  return parts.slice(0, length);
}

/**
 * The subject Lervo names from paths: the longest common directory of those a subject key spells,
 * or the first one's when they share none; null when none does (pli_cb221ec2). A file at the
 * repository root, or under a directory no key spells, such as `.changes`, names nothing, so a
 * commit that adds a release intent beside its packages is named from its packages.
 */
export function agentMemoryPathsSubject(paths: readonly string[]): string | null {
  const parts = paths.map(keyDirectory).filter((part) => part.length > 0);
  const first = parts[0];
  if (first === undefined) return null;
  let length = 0;
  while (length < first.length && parts.every((part) => part[length] === first[length]))
    length += 1;
  return (length === 0 ? first : first.slice(0, length)).join("/");
}

/**
 * The subject `--learned` named from paths before pli_cb221ec2: their longest common directory, or
 * the first path's directory, whatever a key spells. The backfill judges older items by it, since
 * it named them; a name it gave that no key spells was refused, so no item has one.
 */
function namedBeforeKeys(paths: readonly string[]): string {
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
 * its first version: an agent's own record on the subject its paths named then. Nothing else wrote
 * a subject from paths. A pathless record names ".", which no subject is. An agent that typed such
 * a subject itself is taken as Lervo, which joins by paths exactly as before the field existed.
 */
export function agentMemorySubjectWasFromPaths(first: AgentMemoryEntry): boolean {
  return (
    first.level === "agent" &&
    first.source.origin === "agent_record" &&
    first.subject === namedBeforeKeys(first.scope.paths)
  );
}
