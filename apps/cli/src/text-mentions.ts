// Text that named an agent without giving it work (ADR-0700, pli_7cb8f4ac): the name called nobody,
// but the named agent's next turn shows who wrote it, when, and its first line, once. The first line
// is kept here, bounded, in a private file of this host, never in an event: the events are the
// repository's lasting record and cannot forget one message, while this file drops the words as
// soon as they were shown. Showing it reads nothing but this file, so the prompt hook needs no
// provider's transcript reader and no other session's transcript.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { SessionAgent } from "./session-agent.js";

const MAX_FILE_BYTES = 1024 * 1024;
/** At most this many are kept; shown ones go first, then the oldest. */
export const KEPT_TEXT_MENTIONS = 256;
/** One turn shows at most this many; the rest come with the turns after it. */
export const TEXT_MENTIONS_AT_ONCE = 5;
/** The first line is cut at this many characters. */
export const FIRST_LINE_CHARACTERS = 160;

export interface TextMention {
  /** The sender, its conversation, and when its turn's words went out, with the named agent. */
  readonly id: string;
  /** The agent the text named. */
  readonly agentId: string;
  readonly from: { readonly agentId: string; readonly workspaceId: string; readonly name: string };
  readonly sentAt: string;
  /** The text's first line, cut; null when it had none, or once it was shown. */
  readonly line: string | null;
  readonly shownAt: string | null;
}

export class TextMentionsUnreadableError extends Error {
  readonly code = "text_mentions_unreadable";
  constructor() {
    super("Lervo could not read the text that named you without work");
    this.name = "TextMentionsUnreadableError";
  }
}

export function textMentionsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "text-mentions.json");
}

/** Fenced code blocks say no first line: the line is the sender's own words. */
const FENCED = /```[\s\S]*?(?:```|$)/gu;

/** The first line of the words outside code, with its spaces collapsed, cut; null when none. */
export function firstLine(text: string): string | null {
  const line = text
    .replace(FENCED, "\n")
    .split("\n")
    .map((each) => each.replace(/\s+/gu, " ").trim())
    .find((each) => each !== "");
  if (line === undefined) return null;
  const characters = [...line];
  return characters.length <= FIRST_LINE_CHARACTERS
    ? line
    : `${characters.slice(0, FIRST_LINE_CHARACTERS).join("")}…`;
}

/** One entry for each agent a turn's words named and no record backed. */
export function textMentionsOf(input: {
  readonly from: TextMention["from"];
  readonly named: readonly string[];
  readonly sentAt: string;
  readonly text: string;
}): TextMention[] {
  const { from, sentAt } = input;
  const line = firstLine(input.text);
  return input.named.map((agentId) => ({
    id: `${from.agentId}/${from.workspaceId}/${sentAt}/${agentId}`,
    agentId,
    from,
    sentAt,
    line,
    shownAt: null,
  }));
}

async function readKept(path: string): Promise<TextMention[]> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return [];
  const mentions =
    file.status === "read" ? (file.value as { mentions?: unknown } | null)?.mentions : null;
  if (!Array.isArray(mentions)) throw new TextMentionsUnreadableError();
  return mentions as TextMention[];
}

/** Within the bound: shown entries go first, then the oldest that were not shown. */
function bounded(mentions: readonly TextMention[]): TextMention[] {
  let over = mentions.length - KEPT_TEXT_MENTIONS;
  if (over <= 0) return [...mentions];
  const dropped = new Set<string>();
  for (const unshownToo of [false, true])
    for (const { id, shownAt } of mentions)
      if (over > 0 && !dropped.has(id) && (unshownToo || shownAt !== null)) {
        dropped.add(id);
        over -= 1;
      }
  return mentions.filter(({ id }) => !dropped.has(id));
}

/** Keeps the mentions not kept yet, in the order they were sent. */
export async function keepTextMentions(
  path: string,
  mentions: readonly TextMention[],
): Promise<number> {
  if (mentions.length === 0) return 0;
  return withPrivateFileLock(path, async () => {
    const before = await readKept(path);
    const known = new Set(before.map(({ id }) => id));
    const fresh = mentions.filter(({ id }) => !known.has(id));
    if (fresh.length === 0) return 0;
    const all = [...before, ...fresh].toSorted(
      (left, right) => left.sentAt.localeCompare(right.sentAt) || left.id.localeCompare(right.id),
    );
    await writePrivateJsonFile(path, { schemaVersion: 1, mentions: bounded(all) });
    return fresh.length;
  });
}

export interface ShownTextMentions {
  readonly ids: readonly string[];
  readonly text: string;
}

const minute = (at: string) => `${at.slice(0, 10)} ${at.slice(11, 16)}Z`;

function said({ from, sentAt, line }: TextMention): string {
  const words = line === null ? "(it had no first line to keep)" : `"${line}"`;
  return `- ${from.name}, ${minute(sentAt)}, in conversation ${from.workspaceId}: ${words}`;
}

/**
 * What an agent's next turn shows of the text that named it without work, or null when nothing
 * waits. It stays to be shown until {@link textMentionsShown} says it was.
 */
export async function textMentionsFor(
  path: string,
  agentId: string,
): Promise<ShownTextMentions | null> {
  const waiting = (await readKept(path)).filter(
    (mention) => mention.agentId === agentId && mention.shownAt === null,
  );
  if (waiting.length === 0) return null;
  const shown = waiting.slice(0, TEXT_MENTIONS_AT_ONCE);
  const rest = waiting.length - shown.length;
  return {
    ids: shown.map(({ id }) => id),
    text: [
      "[Lervo room] Text that named you without giving you work. It called nobody and asks nothing by itself; a name in your answer calls nobody either, so give or return work on a record if it needs some.",
      ...shown.map(said),
      ...(rest === 0 ? [] : [`${rest} more come with your next turns.`]),
    ].join("\n"),
  };
}

/** Marks mentions as shown and forgets their words, so no later turn shows them again. */
export async function textMentionsShown(
  path: string,
  ids: readonly string[],
  now: string,
): Promise<void> {
  if (ids.length === 0) return;
  await withPrivateFileLock(path, async () => {
    const mentions = (await readKept(path)).map((mention) =>
      ids.includes(mention.id)
        ? { ...mention, line: null, shownAt: mention.shownAt ?? now }
        : mention,
    );
    await writePrivateJsonFile(path, { schemaVersion: 1, mentions });
  });
}

/** For the prompt hook: the session's agent's mentions, or a line saying they could not be read. */
export async function promptTextMentions(
  session: SessionAgent | null,
  environment: NodeJS.ProcessEnv,
): Promise<ShownTextMentions | null> {
  if (session === null) return null;
  try {
    return await textMentionsFor(textMentionsPath(environment), session.agentId);
  } catch (error) {
    if (!(error instanceof TextMentionsUnreadableError)) throw error;
    // Never read as nothing waiting (rule_71ba2fb3); nothing is marked as shown.
    return { ids: [], text: `[Lervo room] ${error.message} (${error.code}).` };
  }
}
