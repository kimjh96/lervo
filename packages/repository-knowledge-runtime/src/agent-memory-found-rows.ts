// The texts an agent's words lead to (ADR-1135): which of them hold the words a recall asks for,
// and what adding a text keeps. How the words and their texts are kept is agent-memory-word-rows',
// and when a text is added is agent-memory-rows' and recall's.
import type { DatabaseSync } from "node:sqlite";

import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { AgentMemoryRowsDamaged } from "./agent-memory-rows-database.js";
import { all, UNKNOWN_OWNER } from "./agent-memory-rows-draft.js";
import {
  heldFields,
  isIn,
  newestFirst,
  newestTexts,
  readWord,
  requireFirstWord,
  WordsDraft,
  type TextPlace,
} from "./agent-memory-word-rows.js";
import { agentMemoryEntryWords } from "./agent-memory-words.js";

/** A text of an agent, and the newest version of its item that gave the item this text. */
export interface IndexedAgentText {
  readonly contentHash: string;
  readonly itemId: string;
  readonly version: number;
  /** The conversation it was written in. */
  readonly conversationId: string | null;
}

type TextRow = IndexedAgentText & { readonly number: number };

const TEXT_ROW = `SELECT number, content_hash AS contentHash, item_id AS itemId, version,
  conversation AS conversationId, held FROM texts`;
const heldText = (agentId: string, row: TextRow) =>
  heldFields(agentId, row.number, row.contentHash, row.itemId, row.version, row.conversationId);

/** The most texts of one word a search begins from, the newest first, so its cost has a bound. */
export const WORD_TEXTS_LIMIT = 1024;

/** A text that holds some of the words asked for. */
type Candidate = TextPlace & { score: number };

/** What a search begins from, and what it can say of the texts it did not begin from. */
export interface FoundAgentTexts {
  /** Those that hold the most of the words first, and of those with as many the newest first. */
  readonly texts: Iterable<IndexedAgentText & Candidate>;
  /**
   * How many texts of one word were passed over, when one of them could stand before `last`, the
   * last text answered with, or among fewer than were asked for: 0 when none could.
   */
  passedOver(last: Pick<Candidate, "version" | "score"> | undefined): number;
}

/** The agent's texts that hold any of `words`. */
export function findAgentTexts(
  database: DatabaseSync,
  agentId: string,
  words: readonly Uint8Array[],
): FoundAgentTexts {
  requireFirstWord(database, agentId);
  const candidates = new Map<number, Candidate>();
  const cut: { word: NonNullable<ReturnType<typeof readWord>>; oldest: TextPlace }[] = [];
  for (const bytes of words) {
    const word = readWord(database, agentId, bytes);
    if (word === null) continue;
    const { texts, more } = newestTexts(database, word, WORD_TEXTS_LIMIT);
    for (const { version, text } of texts) {
      const known = candidates.get(text);
      if (known === undefined) candidates.set(text, { version, text, score: 1 });
      else known.score += 1;
    }
    if (more) cut.push({ word, oldest: texts.at(-1)! });
  }
  // A text that another word led to may hold a word whose newest texts end before it.
  for (const { word, oldest } of cut)
    for (const candidate of candidates.values())
      if (newestFirst(oldest, candidate) < 0 && isIn(database, word, candidate))
        candidate.score += 1;
  const inOrder = [...candidates.values()].sort(
    (left, right) => right.score - left.score || newestFirst(left, right),
  );
  return {
    texts: readTexts(database, agentId, inOrder),
    passedOver(last) {
      if (cut.length === 0) return 0;
      // A text passed over is past the newest ones of every word it holds, so it holds none of the
      // words read whole, and one that holds all of the others is no newer than each word's oldest.
      const newest = Math.min(...cut.map(({ oldest }) => oldest.version));
      const before =
        last !== undefined &&
        (last.score > cut.length || (last.score === cut.length && last.version > newest));
      return before ? 0 : Math.max(...cut.map(({ word }) => word.count - WORD_TEXTS_LIMIT));
    },
  };
}

function* readTexts(
  database: DatabaseSync,
  agentId: string,
  candidates: readonly Candidate[],
): Generator<IndexedAgentText & Candidate> {
  const read = database.prepare(`${TEXT_ROW} WHERE number = ? AND agent = ?`);
  for (const candidate of candidates) {
    const row = read.get(candidate.text, agentId) as (TextRow & { held: string }) | undefined;
    if (row === undefined || heldText(agentId, row) !== row.held)
      throw new AgentMemoryRowsDamaged("A text of an agent is not what was written.");
    const { contentHash, itemId, conversationId } = row;
    yield { contentHash, itemId, conversationId, ...candidate };
  }
}

/** A version of an item. */
export interface AgentVersionPlace {
  readonly itemId: string;
  readonly version: number;
}

/**
 * How many versions have a text that no recall of `agentId` looked at and may be the agent's, so the
 * texts found cannot be from them, beside those of `unread`, which the asking recall tried to open.
 * An unread one that its item's ID has given to another agent since is among neither.
 */
export function countUnsearched(
  database: DatabaseSync,
  agentId: string,
  unread: readonly AgentVersionPlace[],
): number {
  const waiting = `SELECT COUNT(content_hash) AS count FROM versions
    WHERE owner IN (?, ?) AND searched = 0`;
  const count = (which = "", ...values: (string | number)[]) =>
    all<{ count: number }>(database, waiting + which, agentId, UNKNOWN_OWNER, ...values)[0]!.count;
  return unread.reduce(
    (left, { itemId, version }) =>
      left - count(" AND item_id = ? AND version = ?", itemId, version),
    count(),
  );
}

/** A version of an item, and the text it gave the item. */
export type AgentTextVersion = Omit<IndexedAgentText, "conversationId"> & {
  readonly entry: AgentMemoryEntry;
};

/** Adds texts to what `agentId` is found by, or moves one that is there to a newer version. */
export function addAgentTexts(
  database: DatabaseSync,
  agentId: string,
  versions: readonly AgentTextVersion[],
): void {
  const newest = new Map<string, AgentTextVersion>();
  for (const version of versions)
    if ((newest.get(version.contentHash)?.version ?? 0) < version.version)
      newest.set(version.contentHash, version);
  const keep = database.prepare("INSERT OR REPLACE INTO texts VALUES (?, ?, ?, ?, ?, ?, ?)");
  const words = new WordsDraft(database, agentId);
  // Each word's texts are added together, so its row is read and written once.
  const added = new Map<string, TextPlace[]>();
  for (const { contentHash, itemId, version, entry } of newest.values()) {
    const [known] = all<TextRow>(
      database,
      `${TEXT_ROW} WHERE agent = ? AND content_hash = ?`,
      agentId,
      contentHash,
    );
    if (known !== undefined && known.version >= version) continue;
    const [last] = all<{ number: number }>(
      database,
      "SELECT number FROM texts ORDER BY number DESC LIMIT 1",
    );
    const number = known?.number ?? (last?.number ?? 0) + 1;
    const conversationId = entry.workspaceId;
    const row = { number, contentHash, itemId, version, conversationId };
    const held = heldText(agentId, row);
    keep.run(number, agentId, contentHash, itemId, version, conversationId, held);
    for (const word of agentMemoryEntryWords(entry)) {
      if (known !== undefined) words.remove(word, { version: known.version, text: number });
      const key = word.toString("hex");
      const places = added.get(key);
      if (places === undefined) added.set(key, [{ version, text: number }]);
      else places.push({ version, text: number });
    }
  }
  for (const [word, places] of added) words.add(Buffer.from(word, "hex"), places);
}
