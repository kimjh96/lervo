// The words an agent's text is found by, and how a row keeps them (ADR-WORDS). A text never
// changes under its content hash, so its words are read from it once; what is kept are hashes of
// them, never the text. Code that finds a text by other words must raise the number in the name of
// the rows' file (agent-memory-rows-database), so it never reads words made by other rules.
import { createHash } from "node:crypto";

import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

/** What a path or an ID is written with, and what separates its parts. */
const JOINERS = /[_/.-]+/u;
const JOINERS_AT_AN_END = /^[_/.-]+|[_/.-]+$/gu;
const MINIMUM_WORD_LENGTH = 2;

/** The words of `text`, a path or an ID as one word, without the punctuation beside it. */
export function agentMemoryWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}_/.-]+/u)
        .map((word) => word.replace(JOINERS_AT_AN_END, ""))
        .filter((word) => word.length >= MINIMUM_WORD_LENGTH),
    ),
  ];
}

/**
 * The words `text` is found by: each word, and each part of a path or an ID. A query's own path
 * stays whole, so asking for one path does not find every entry that shares a directory with it.
 */
function foundBy(text: string): ReadonlySet<string> {
  const whole = agentMemoryWords(text);
  return new Set([
    ...whole,
    ...whole
      .flatMap((word) => word.split(JOINERS))
      .filter((part) => part.length >= MINIMUM_WORD_LENGTH),
  ]);
}

/** Two words that share these bytes of their hash would find each other's texts: one in 2^64. */
const WORD_BYTES = 8;
const wordHash = (word: string) =>
  createHash("sha256").update(word).digest().subarray(0, WORD_BYTES);

/** What a row keeps of a text: the conversation it was written in and its words, as hashes. */
export interface SearchedAgentText {
  readonly contentHash: string;
  readonly conversationId: string | null;
  readonly words: Uint8Array;
}

export function searchedAgentText(contentHash: string, entry: AgentMemoryEntry): SearchedAgentText {
  const words = [...foundBy(`${entry.subject} ${entry.text}`)].map(wordHash);
  return { contentHash, conversationId: entry.workspaceId, words: Buffer.concat(words) };
}

/** How many of `terms` a text is found by. */
export function agentMemoryScore(terms: readonly string[]): (words: Uint8Array) => number {
  const wanted = terms.map(wordHash);
  return (words) => {
    const kept = Buffer.from(words.buffer, words.byteOffset, words.byteLength);
    return wanted.filter((word) => {
      // A match that begins inside a kept word is two neighbours' bytes, not a word.
      let at = kept.indexOf(word);
      while (at !== -1 && at % WORD_BYTES !== 0) at = kept.indexOf(word, at + 1);
      return at !== -1;
    }).length;
  };
}

/** The number that tells whether a row still says what was written of `agentId`'s text. */
export function searchedTextNumber(agentId: string, text: SearchedAgentText): string {
  return createHash("sha256")
    .update(JSON.stringify([agentId, text.contentHash, text.conversationId]))
    .update(text.words)
    .digest("hex");
}
