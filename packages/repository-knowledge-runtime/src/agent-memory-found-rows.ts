// The index from a word to an agent's texts, kept beside the agent's rows (ADR-WORDS), so a recall
// reads the rows of the words it was asked for and not those of everything the agent wrote, and a
// new text adds a row for each of its words and rewrites no list of older texts. When a text is
// added, and what a search does with what it finds, is agent-memory-rows' and recall's.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { AgentMemoryRowsDamaged } from "./agent-memory-rows-database.js";
import { all } from "./agent-memory-rows-draft.js";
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

interface WordRow {
  readonly number: number;
  readonly word: Uint8Array;
  /** The agent's next word in order, empty for its last. */
  readonly next: Uint8Array;
  /** The exclusive or of the numbers its rows in `found` have, so a lost row shows. */
  readonly texts: string;
}

const TEXT_ROW = `SELECT number, content_hash AS contentHash, item_id AS itemId, version,
  conversation AS conversationId, held FROM texts`;
/** Before every word and after every word: the row an agent's order of words begins and ends with. */
const NO_WORD = Buffer.alloc(0);
const HELD_DIGITS = 16;

const digits = (said: string) =>
  createHash("sha256").update(said).digest("hex").slice(0, HELD_DIGITS);
/** The number that tells whether a row still says what was written, whatever it says. */
const held = (...fields: (string | number | null)[]) => digits(JSON.stringify(fields));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const same = (left: Uint8Array, right: Uint8Array) => Buffer.compare(left, right) === 0;

const heldWord = (agentId: string, { number, word, next, texts }: WordRow) =>
  held(agentId, number, hex(word), hex(next), texts);
const heldText = (agentId: string, row: TextRow) =>
  held(agentId, row.number, row.contentHash, row.itemId, row.version, row.conversationId);

/** `texts` of a word with one text more, or, for all its texts in turn, what it must be. */
const withText = (texts: bigint, text: number) => texts ^ BigInt(`0x${digits(`text ${text}`)}`);
const numberOf = (texts: string) => BigInt(`0x${texts}`);

/** The row of the agent's last word up to `word`, or null while no text of the agent was added. */
function lastUpTo(database: DatabaseSync, agentId: string, word: Uint8Array): WordRow | null {
  const [row] = all<WordRow & { held: string }>(
    database,
    `SELECT number, word, next, texts, held FROM words
     WHERE agent = ? AND word <= ? ORDER BY word DESC LIMIT 1`,
    agentId,
    word,
  );
  if (row === undefined) return null;
  if (heldWord(agentId, row) !== row.held)
    throw new AgentMemoryRowsDamaged("A word of an agent's texts is not what was written.");
  return row;
}

/**
 * The numbers of the texts `word` is in. Each word names the next one, so a word without a row is
 * one the agent never wrote only while the word before it names a later one; else its row was lost.
 */
function textsWith(database: DatabaseSync, agentId: string, word: Uint8Array): number[] {
  const row = lastUpTo(database, agentId, word);
  if (row === null) return [];
  if (!same(row.word, word)) {
    if (row.next.length > 0 && Buffer.compare(row.next, word) <= 0)
      throw new AgentMemoryRowsDamaged("A word of an agent's texts has lost its row.");
    return [];
  }
  const found = all<{ text: number }>(
    database,
    "SELECT text FROM found WHERE word = ?",
    row.number,
  ).map(({ text }) => text);
  if (found.reduce(withText, 0n) !== numberOf(row.texts))
    throw new AgentMemoryRowsDamaged("The texts a word is in are not what was written.");
  return found;
}

/**
 * The agent's texts that hold any of `words`: those that hold the most of them first, and of the
 * texts with the same number the one of the newest version first. Texts that hold fewer are read
 * only once the caller asks for more than hold the most.
 */
export function* findAgentTexts(
  database: DatabaseSync,
  agentId: string,
  words: readonly Uint8Array[],
): Generator<IndexedAgentText & { readonly score: number }> {
  if (lastUpTo(database, agentId, NO_WORD) === null) {
    const looked = "SELECT 1 FROM versions WHERE owner = ? AND searched = 1 LIMIT 1";
    if (all(database, looked, agentId).length > 0)
      throw new AgentMemoryRowsDamaged("The words of an agent's texts have lost their first row.");
  }
  const scores = new Map<number, number>();
  for (const word of words)
    for (const number of textsWith(database, agentId, word))
      scores.set(number, (scores.get(number) ?? 0) + 1);
  const byScore = new Map<number, number[]>();
  for (const [number, score] of scores) {
    const others = byScore.get(score);
    if (others === undefined) byScore.set(score, [number]);
    else others.push(number);
  }
  const read = database.prepare(`${TEXT_ROW} WHERE number = ? AND agent = ?`);
  for (const [score, numbers] of [...byScore].sort(([left], [right]) => right - left)) {
    const texts = numbers.map((number) => {
      const row = read.get(number, agentId) as (TextRow & { held: string }) | undefined;
      if (row === undefined || heldText(agentId, row) !== row.held)
        throw new AgentMemoryRowsDamaged("A text of an agent is not what was written.");
      return row;
    });
    texts.sort((left, right) => right.version - left.version || left.number - right.number);
    for (const { contentHash, itemId, version, conversationId } of texts)
      yield { contentHash, itemId, version, conversationId, score };
  }
}

/** Adds texts to what `agentId` is found by, or names a newer version of one that is there. */
export function addAgentTexts(
  database: DatabaseSync,
  agentId: string,
  texts: Iterable<Omit<IndexedAgentText, "conversationId"> & { readonly entry: AgentMemoryEntry }>,
): void {
  const keepText = database.prepare("INSERT OR REPLACE INTO texts VALUES (?, ?, ?, ?, ?, ?, ?)");
  const keepWord = database.prepare("INSERT OR REPLACE INTO words VALUES (?, ?, ?, ?, ?, ?)");
  const keepFound = database.prepare("INSERT INTO found VALUES (?, ?)");
  const nextNumber = (table: "texts" | "words"): number => {
    const [last] = all<{ number: number }>(
      database,
      `SELECT number FROM ${table} ORDER BY number DESC LIMIT 1`,
    );
    return (last?.number ?? 0) + 1;
  };
  const writeWord = (row: WordRow) =>
    keepWord.run(row.number, agentId, row.word, row.next, row.texts, heldWord(agentId, row));
  /** The row of `word`, which is made between its neighbours when it is new. */
  const wordRow = (word: Uint8Array): WordRow => {
    const before = lastUpTo(database, agentId, word);
    if (before !== null && same(before.word, word)) return before;
    const row = { number: nextNumber("words"), word, next: before?.next ?? NO_WORD, texts: "0" };
    writeWord(row);
    if (before !== null) writeWord({ ...before, next: word });
    return row;
  };
  wordRow(NO_WORD);
  for (const { contentHash, itemId, version, entry } of texts) {
    const [known] = all<TextRow>(
      database,
      `${TEXT_ROW} WHERE agent = ? AND content_hash = ?`,
      agentId,
      contentHash,
    );
    if (known !== undefined && known.version >= version) continue;
    const number = known?.number ?? nextNumber("texts");
    const conversationId = entry.workspaceId;
    const row = { number, contentHash, itemId, version, conversationId };
    const said = heldText(agentId, row);
    keepText.run(number, agentId, contentHash, itemId, version, conversationId, said);
    if (known !== undefined) continue;
    for (const word of agentMemoryEntryWords(entry)) {
      const of = wordRow(word);
      keepFound.run(of.number, number);
      writeWord({ ...of, texts: withText(numberOf(of.texts), number).toString(16) });
    }
  }
}
