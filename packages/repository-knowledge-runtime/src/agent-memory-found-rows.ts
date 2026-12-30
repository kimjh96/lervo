// The index from a word to an agent's texts, kept beside the agent's rows (ADR-WORDS), so a recall
// reads the rows of the words it was asked for and not those of everything the agent wrote. When a
// text is added, and what a search does with what it finds, is agent-memory-rows' and recall's.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { AgentMemoryRowsDamaged } from "./agent-memory-rows-database.js";
import { all } from "./agent-memory-rows-draft.js";
import { agentMemoryEntryWords } from "./agent-memory-words.js";

/** A text a word was found in. */
export interface FoundAgentText {
  readonly contentHash: string;
  /** The conversation it was written in. */
  readonly conversationId: string | null;
  /** How many of the words asked for it is found by. */
  readonly score: number;
}

interface WordRow {
  readonly word: Uint8Array;
  /** The agent's next word in order, empty for its last. */
  readonly next: Uint8Array;
  /** The numbers of the texts the word is in. */
  readonly texts: Uint8Array;
}

const WORD_ROW = "SELECT word, next, texts, held FROM words WHERE agent = ?";
/** Before every word and after every word: the row an agent's order of words begins and ends with. */
const NO_WORD = Buffer.alloc(0);
const TEXT_NUMBER_BYTES = 4;
const HELD_DIGITS = 16;

/** The number that tells whether a row still says what was written, whatever it says. */
function held(...fields: (string | number | null | Uint8Array)[]): string {
  const said = fields.map((field) =>
    field instanceof Uint8Array ? Buffer.from(field).toString("hex") : field,
  );
  return createHash("sha256").update(JSON.stringify(said)).digest("hex").slice(0, HELD_DIGITS);
}

function wordRow(agentId: string, row: (WordRow & { held: string }) | undefined): WordRow | null {
  if (row === undefined) return null;
  if (held(agentId, row.word, row.next, row.texts) !== row.held)
    throw new AgentMemoryRowsDamaged("A word of an agent's texts is not what was written.");
  return row;
}

/** The row of the agent's last word up to `word`, or null while no text of the agent was added. */
function lastUpTo(database: DatabaseSync, agentId: string, word: Uint8Array): WordRow | null {
  const [row] = all<WordRow & { held: string }>(
    database,
    `${WORD_ROW} AND word <= ? ORDER BY word DESC LIMIT 1`,
    agentId,
    word,
  );
  return wordRow(agentId, row);
}

const same = (left: Uint8Array, right: Uint8Array) => Buffer.compare(left, right) === 0;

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
  const numbers = Buffer.from(row.texts);
  return Array.from({ length: numbers.length / TEXT_NUMBER_BYTES }, (_, index) =>
    numbers.readUInt32BE(index * TEXT_NUMBER_BYTES),
  );
}

/** The agent's texts that hold any of `words`, those that hold the most of them first. */
export function findAgentTexts(
  database: DatabaseSync,
  agentId: string,
  words: readonly Uint8Array[],
): FoundAgentText[] {
  const [any] = all(database, "SELECT 1 FROM texts WHERE agent = ? LIMIT 1", agentId);
  if (any !== undefined && lastUpTo(database, agentId, NO_WORD) === null)
    throw new AgentMemoryRowsDamaged("The words of an agent's texts have lost their first row.");
  const scores = new Map<number, number>();
  for (const word of words)
    for (const number of textsWith(database, agentId, word))
      scores.set(number, (scores.get(number) ?? 0) + 1);
  const read = database.prepare(
    `SELECT content_hash AS contentHash, conversation AS conversationId, held
     FROM texts WHERE number = ? AND agent = ?`,
  );
  return [...scores]
    .map(([number, score]) => {
      const row = read.get(number, agentId) as
        { contentHash: string; conversationId: string | null; held: string } | undefined;
      if (
        row === undefined ||
        held(agentId, number, row.contentHash, row.conversationId) !== row.held
      )
        throw new AgentMemoryRowsDamaged("A text of an agent is not what was written.");
      return { contentHash: row.contentHash, conversationId: row.conversationId, score };
    })
    .sort((left, right) => right.score - left.score);
}

/** Adds the texts to what `agentId` is found by; one that is there already changes nothing. */
export function addAgentTexts(
  database: DatabaseSync,
  agentId: string,
  opened: ReadonlyMap<string, AgentMemoryEntry>,
): void {
  const known = database.prepare("SELECT 1 FROM texts WHERE agent = ? AND content_hash = ?");
  const [{ last }] = all<{ last: number }>(
    database,
    "SELECT COALESCE(MAX(number), 0) AS last FROM texts",
  ) as [{ last: number }];
  const addText = database.prepare("INSERT INTO texts VALUES (?, ?, ?, ?, ?)");
  const added = new Map<string, number[]>();
  let number = last;
  for (const [contentHash, entry] of opened) {
    if (known.get(agentId, contentHash) !== undefined) continue;
    number += 1;
    const { workspaceId } = entry;
    const said = held(agentId, number, contentHash, workspaceId);
    addText.run(number, agentId, contentHash, workspaceId, said);
    for (const word of agentMemoryEntryWords(entry)) {
      const key = word.toString("hex");
      added.set(key, [...(added.get(key) ?? []), number]);
    }
  }
  if (added.size === 0) return;
  const keep = database.prepare("INSERT OR REPLACE INTO words VALUES (?, ?, ?, ?, ?)");
  const write = ({ word, next, texts }: WordRow) =>
    keep.run(agentId, word, next, texts, held(agentId, word, next, texts));
  if (lastUpTo(database, agentId, NO_WORD) === null)
    write({ word: NO_WORD, next: NO_WORD, texts: NO_WORD });
  for (const [key, numbers] of added) {
    const word = Buffer.from(key, "hex");
    const more = Buffer.alloc(numbers.length * TEXT_NUMBER_BYTES);
    numbers.forEach((of, index) => more.writeUInt32BE(of, index * TEXT_NUMBER_BYTES));
    const before = lastUpTo(database, agentId, word)!;
    if (same(before.word, word)) {
      write({ ...before, texts: Buffer.concat([before.texts, more]) });
      continue;
    }
    write({ word, next: before.next, texts: more });
    write({ ...before, next: word });
  }
}
