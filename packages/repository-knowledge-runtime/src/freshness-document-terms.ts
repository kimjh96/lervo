// What a document says that the lines of a changed file are compared with (ADR-1218): the names it
// writes in backticks, the words of the lines that are about the file, and its other words.
import type { DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import { spokenWords } from "./freshness-spoken-words.js";

/** Shorter words are in most lines and tell nothing of what a line is about. */
const MINIMUM_WORD_LETTERS = 3;

export interface FreshnessDocumentTerms {
  /** Each name as the document writes it. */
  names: string[];
  /** The words of the lines that are about the file, without those of the file's own name. */
  nearWords: string[];
  otherWords: string[];
}

/** The names `text` writes in backticks. */
export const namesIn = (text: string): string[] => [
  ...new Set([...text.matchAll(/`([^`\n]+)`/gu)].map(([, span]) => span!)),
];

const wordsOf = (text: string) =>
  spokenWords(text)
    .trim()
    .split(" ")
    .filter((word) => word.length >= MINIMUM_WORD_LETTERS);

/** The one-based lines of the document that `finding` holds to be about the file at `path`. */
function linesAbout(finding: DocumentFreshnessFindingV1, path: string): Set<number> {
  const names = (told: string | null) => told !== null && told.replace(/^path:/u, "") === path;
  return new Set([
    ...(finding.suspicions ?? [])
      .filter(({ target, via }) => names(target) || names(via))
      .map(({ line }) => line),
    ...finding.references.filter(({ target }) => target === path).map(({ line }) => line),
  ]);
}

/** What `text`, the document or the part of it that is asked about, says beside the file's own name. */
export function freshnessDocumentTerms(input: {
  finding: DocumentFreshnessFindingV1;
  /** The whole document, whose lines the finding counts. */
  documentText: string;
  text: string;
  path: string;
}): FreshnessDocumentTerms {
  const { path } = input;
  const about = linesAbout(input.finding, path);
  const near = input.documentText
    .split("\n")
    .filter((line, index) => about.has(index + 1) || line.includes(path));
  const own = spokenWords(path);
  const isOther = (term: string) => !own.includes(spokenWords(term));
  const nearWords = new Set(near.flatMap(wordsOf).filter(isOther));
  return {
    names: namesIn(input.text).filter((name) => spokenWords(name).trim() !== "" && isOther(name)),
    nearWords: [...nearWords],
    otherWords: [...new Set(wordsOf(input.text))].filter(
      (word) => isOther(word) && !nearWords.has(word),
    ),
  };
}
