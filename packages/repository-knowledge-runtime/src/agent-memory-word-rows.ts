// The words of an agent's texts and, for each word, its texts in the order a recall answers in
// (ADR-1135). Both orders are chains, in which each row names the one after it: reading a part of
// one tells whether a row of that part was lost, and a new row touches its neighbours alone, so
// neither costs what the agent wrote before. What a text is, and what a search does with the texts
// of several words, is agent-memory-found-rows'.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { AgentMemoryRowsDamaged } from "./agent-memory-rows-database.js";
import { all } from "./agent-memory-rows-draft.js";

/** Where a text stands among those of a word: by the version that gave it, then by its number. */
export interface TextPlace {
  readonly version: number;
  readonly text: number;
}
/** The end of every chain of texts, older than each of them. */
const NO_TEXT: TextPlace = { version: 0, text: 0 };

/** Less than 0 when `left` stands before `right`, the newest first. */
export const newestFirst = (left: TextPlace, right: TextPlace): number =>
  right.version - left.version || right.text - left.text;
const older = (left: TextPlace, right: TextPlace) => newestFirst(left, right) > 0;
const samePlace = (left: TextPlace, right: TextPlace) => newestFirst(left, right) === 0;

/** A word of an agent. */
export interface WordRow {
  readonly number: number;
  readonly word: Uint8Array;
  /** The agent's next word in order, `NO_WORD` for its last. */
  readonly next: Uint8Array;
  /** How many texts it is in. */
  readonly count: number;
  /** The newest of them. */
  readonly newest: TextPlace;
}
/**
 * The row an agent's chain of words begins with, and what its last word names. One zero byte stands
 * before the eight of any word. No bytes would too, but Node 22 writes those back as NULL once it
 * has read them from SQLite.
 */
const NO_WORD = Buffer.of(0);

/** A text of a word, which names the next older one. */
type LinkedText = TextPlace & { readonly next: TextPlace };
interface LinkedTextColumns extends TextPlace {
  readonly nextVersion: number;
  readonly nextText: number;
}
const LINKED = `SELECT version, text, next_version AS nextVersion, next_text AS nextText
  FROM found WHERE word = ?`;
const linked = ({ version, text, nextVersion, nextText }: LinkedTextColumns): LinkedText => ({
  version,
  text,
  next: { version: nextVersion, text: nextText },
});

const HELD_DIGITS = 16;
/** The number that tells whether a row still says what was written, whatever it says. */
export const heldFields = (...fields: (string | number | null)[]): string =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, HELD_DIGITS);

const heldWord = (agentId: string, { number, word, next, count, newest }: WordRow) =>
  heldFields(
    agentId,
    number,
    Buffer.from(word).toString("hex"),
    Buffer.from(next).toString("hex"),
    count,
    newest.version,
    newest.text,
  );

/**
 * The row of the agent's last word up to `word`, or null while no text of the agent was added. A
 * lost row shows here, to a search and to a new text alike: a word written over the gap would hide
 * it for good.
 */
function lastUpTo(database: DatabaseSync, agentId: string, word: Uint8Array): WordRow | null {
  const [row] = all<
    Omit<WordRow, "newest"> & { held: string; newestVersion: number; newestText: number }
  >(
    database,
    `SELECT number, word, next, count, newest_version AS newestVersion,
       newest_text AS newestText, held
     FROM words WHERE agent = ? AND word <= ? ORDER BY word DESC LIMIT 1`,
    agentId,
    word,
  );
  if (row === undefined) return null;
  const { newestVersion, newestText, held, ...rest } = row;
  const kept = { ...rest, newest: { version: newestVersion, text: newestText } };
  if (heldWord(agentId, kept) !== held)
    throw new AgentMemoryRowsDamaged("A word of an agent's texts is not what was written.");
  const itself = Buffer.compare(kept.word, word) === 0;
  const last = Buffer.compare(kept.next, NO_WORD) === 0;
  if (!itself && !last && Buffer.compare(kept.next, word) <= 0)
    throw new AgentMemoryRowsDamaged("A word of an agent's texts has lost its row.");
  return kept;
}

/** Refuses words without their first row once a text of `agentId` was looked at, which made it. */
export function requireFirstWord(database: DatabaseSync, agentId: string): void {
  if (lastUpTo(database, agentId, NO_WORD) !== null) return;
  const looked = "SELECT 1 FROM versions WHERE owner = ? AND searched = 1 LIMIT 1";
  if (all(database, looked, agentId).length > 0)
    throw new AgentMemoryRowsDamaged("The words of an agent's texts have lost their first row.");
}

/** The row of `word`, or null when no text of `agentId` holds it. */
export function readWord(
  database: DatabaseSync,
  agentId: string,
  word: Uint8Array,
): WordRow | null {
  const row = lastUpTo(database, agentId, word);
  return row !== null && Buffer.compare(row.word, word) === 0 ? row : null;
}

const textLost = () => new AgentMemoryRowsDamaged("A word has lost one of the texts it is in.");

/** The newest `limit` texts of a word, and whether it is in older ones too. */
export function newestTexts(
  database: DatabaseSync,
  word: WordRow,
  limit: number,
): { texts: TextPlace[]; more: boolean } {
  const texts = all<LinkedTextColumns>(
    database,
    `${LINKED} ORDER BY version DESC, text DESC LIMIT ?`,
    word.number,
    limit,
  ).map(linked);
  let next = word.newest;
  for (const text of texts) {
    if (!samePlace(text, next)) throw textLost();
    next = text.next;
  }
  const more = !samePlace(next, NO_TEXT);
  if (more && texts.length < limit) throw textLost();
  return { texts, more };
}

/** The text of a word at `place`, or else the one after which it would stand, null for the word. */
function atOrBefore(database: DatabaseSync, word: WordRow, place: TextPlace): LinkedText | null {
  const [row] = all<LinkedTextColumns>(
    database,
    `${LINKED} AND (version, text) >= (?, ?) ORDER BY version, text LIMIT 1`,
    word.number,
    place.version,
    place.text,
  );
  const found = row === undefined ? null : linked(row);
  if (found !== null && samePlace(found, place)) return found;
  if (!older(found?.next ?? word.newest, place)) throw textLost();
  return found;
}

/** Whether the word is in the text at `place`. */
export function isIn(database: DatabaseSync, word: WordRow, place: TextPlace): boolean {
  const found = atOrBefore(database, word, place);
  return found !== null && samePlace(found, place);
}

/** Adds and moves the texts of an agent's words. */
export class WordsDraft {
  readonly #database: DatabaseSync;
  readonly #agentId: string;
  readonly #keepWord;
  readonly #keepText;
  readonly #removeText;

  constructor(database: DatabaseSync, agentId: string) {
    this.#database = database;
    this.#agentId = agentId;
    this.#keepWord = database.prepare(
      "INSERT OR REPLACE INTO words VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.#keepText = database.prepare("INSERT OR REPLACE INTO found VALUES (?, ?, ?, ?, ?)");
    this.#removeText = database.prepare(
      "DELETE FROM found WHERE word = ? AND version = ? AND text = ?",
    );
    requireFirstWord(database, agentId);
    this.#wordOf(NO_WORD);
  }

  #writeWord(row: WordRow): void {
    const { number, word, next, count, newest } = row;
    const held = heldWord(this.#agentId, row);
    this.#keepWord.run(number, this.#agentId, word, next, count, newest.version, newest.text, held);
  }

  /** The row of `word`, which is made between its neighbours when it is new. */
  #wordOf(word: Uint8Array): WordRow {
    const before = lastUpTo(this.#database, this.#agentId, word);
    if (before !== null && Buffer.compare(before.word, word) === 0) return before;
    const [last] = all<{ number: number }>(
      this.#database,
      "SELECT number FROM words ORDER BY number DESC LIMIT 1",
    );
    const number = (last?.number ?? 0) + 1;
    const row = { number, word, next: before?.next ?? NO_WORD, count: 0, newest: NO_TEXT };
    this.#writeWord(row);
    if (before !== null) this.#writeWord({ ...before, next: word });
    return row;
  }

  /** Makes `next` what comes after `before` in the chain of `word`, or first in it for null. */
  #link(word: WordRow, before: LinkedText | null, next: TextPlace): WordRow {
    if (before === null) return { ...word, newest: next };
    this.#keepText.run(word.number, before.version, before.text, next.version, next.text);
    return word;
  }

  /** The texts at `places` hold `word`. */
  add(word: Uint8Array, places: readonly TextPlace[]): void {
    let row = this.#wordOf(word);
    // The oldest first, so a text newer than those before needs no look for its neighbour.
    for (const place of [...places].sort(newestFirst).reverse()) {
      const before = older(row.newest, place) ? null : atOrBefore(this.#database, row, place);
      if (before !== null && samePlace(before, place)) continue;
      const next = before?.next ?? row.newest;
      this.#keepText.run(row.number, place.version, place.text, next.version, next.text);
      row = { ...this.#link(row, before, place), count: row.count + 1 };
    }
    this.#writeWord(row);
  }

  /** The text at `place`, which holds `word`, stands there no more. */
  remove(word: Uint8Array, place: TextPlace): void {
    const row = this.#wordOf(word);
    const text = atOrBefore(this.#database, row, place);
    if (text === null || !samePlace(text, place)) throw textLost();
    this.#removeText.run(row.number, place.version, place.text);
    // Without its own row, the text before it is the one that still names it.
    const [column] = all<LinkedTextColumns>(
      this.#database,
      `${LINKED} AND (version, text) > (?, ?) ORDER BY version, text LIMIT 1`,
      row.number,
      place.version,
      place.text,
    );
    const before = column === undefined ? null : linked(column);
    if (!samePlace(before?.next ?? row.newest, place)) throw textLost();
    this.#writeWord({ ...this.#link(row, before, text.next), count: row.count - 1 });
  }
}
