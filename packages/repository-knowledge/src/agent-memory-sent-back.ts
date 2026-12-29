/**
 * What work sent back teaches its author, by a review (ADR-0885) or by whoever takes its result
 * (ADR-0895): the reason in the sender's own words, on the files it is about. A reason is often
 * longer than one entry's text, and what to change usually stands at its end, so it is kept in
 * parts rather than cut at the first entry's bound. Pure: callers read the review, the files, and
 * the store.
 */
import { AGENT_MEMORY_TEXT_LIMIT, type AgentMemoryEntry } from "./agent-memory-entry.js";
import { namedFiles, type NameableFiles } from "./agent-memory-paths.js";
import { sha256 } from "./integrity.js";
import { shortCommit } from "./short-commit.js";

const SUBJECT_PREFIX = "sent-back/";
/** Parts one reason takes at most: four held 414 of 435 reasons whole (ADR-0885). */
const SENT_BACK_PART_LIMIT = 4;
const REASON_KEY_LENGTH = 8;

export interface SentBackWork {
  /** The record it was sent back on: the review's, or the work's own. */
  readonly itemId: string;
  /** The record of the work it judged, when it names one. */
  readonly reviewed: string | null;
  /** The commit it judged, when it named one. */
  readonly commit: string | null;
  readonly reason: string;
}

/** Whether the entry is a reason its agent's work was sent back for. */
export function isSentBackLesson(entry: AgentMemoryEntry): boolean {
  return entry.source.origin === "observed" && entry.subject.startsWith(SUBJECT_PREFIX);
}

/** What every part of one reason shares: its agent, and the subject of its first part. */
export function sentBackReasonKey(entry: AgentMemoryEntry): string {
  const [prefix, record, reason] = entry.subject.split("/");
  return [entry.agentId, prefix, record, reason].join("/");
}

/** Where the longest whole sentence within `limit` characters ends; else a word, else the limit. */
function breakAt(characters: readonly string[], limit: number): number {
  if (characters.length <= limit) return characters.length;
  let word = 0;
  for (let at = limit; at > 0; at -= 1) {
    if (characters[at] !== " ") continue;
    if (word === 0) word = at;
    // A sentence end in the first half would leave most of the entry empty.
    if (at < limit / 2) break;
    if (/[.!?]/u.test(characters[at - 1]!)) return at;
  }
  return word === 0 ? limit : word;
}

/** The reason in reading order, each part within `limit`, and how many characters are left out. */
function reasonParts(reason: string, limit: number): { parts: string[]; omitted: number } {
  let rest = [...reason.replace(/\s+/gu, " ").trim()];
  const parts: string[] = [];
  while (rest.length > 0 && parts.length < SENT_BACK_PART_LIMIT) {
    const end = breakAt(rest, limit);
    parts.push(rest.slice(0, end).join(""));
    rest = [...rest.slice(end).join("").trimStart()];
  }
  return { parts, omitted: rest.length };
}

/**
 * The reason as entries' subjects and texts, in order. A subject names the record and the reason,
 * so a record sent back twice keeps both reasons, and the same one again is no new item.
 */
export function sentBackLessons(work: SentBackWork): { subject: string; text: string }[] {
  const at = work.commit === null ? "" : ` at ${shortCommit(work.commit)}`;
  const label = (part: number, count: number) =>
    `Sent back${at}${count === 1 ? "" : ` (${part}/${count})`}: `;
  const left = (count: number) => (count === 0 ? "" : ` [${count} more characters not kept]`);
  const room = AGENT_MEMORY_TEXT_LIMIT - label(SENT_BACK_PART_LIMIT, SENT_BACK_PART_LIMIT).length;
  const whole = reasonParts(work.reason, room);
  // Only a reason that does not fit gives up room to say how much of it is missing.
  const { parts, omitted } =
    whole.omitted === 0 ? whole : reasonParts(work.reason, room - left(work.reason.length).length);
  const key = sha256(work.reason).slice("sha256:".length).slice(0, REASON_KEY_LENGTH);
  const subject = `${SUBJECT_PREFIX}${work.itemId.slice("pli_".length)}/${key}`;
  return parts.map((text, index) => ({
    subject: index === 0 ? subject : `${subject}/${index + 1}`,
    text: `${label(index + 1, parts.length)}${text}${index === parts.length - 1 ? left(omitted) : ""}`,
  }));
}

/**
 * The files the reason is about: those it names, in the change first, else in the repository; the
 * whole change only when it names no file of it. A file made after the judged commit, which only
 * `later` holds, is where the fix went and not all the reason is about, so it joins the change.
 */
export function sentBackPaths(reason: string, files: NameableFiles): string[] {
  const about = namedFiles(reason, files);
  const judged = new Set([...files.changed, ...files.repository]);
  return about.some((file) => judged.has(file)) ? about : [...files.changed, ...about];
}
