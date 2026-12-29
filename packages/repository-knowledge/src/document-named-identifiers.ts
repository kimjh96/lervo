/**
 * The names of code a document holds, read from its text alone. The lifecycle asks which of them a
 * change touched (ADR-0562), and freshness asks which of them no source holds any more.
 */

import { isHistoricalReferenceLine } from "./document-freshness-references.js";

const fencePattern = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)/u;
const inlineCodePattern = /(`+)([^`]+?)\1(?!`)/gu;
const wordPattern = /[A-Za-z_$][A-Za-z0-9_$]*/gu;
/** camelCase, PascalCase with an inner capital, snake_case, or SCREAMING_CASE outside code. */
const identifierShape =
  /^(?:[a-z$][a-z0-9$]*[A-Z][A-Za-z0-9$]*|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[A-Za-z0-9$]+_[A-Za-z0-9_$]+)$/u;
/** A path, file name, flag, or shell command in a code span names a location, not a code name. */
const locationSpan =
  /^(?:[^\s]*[/\\][^\s]*|[^\s]+\.[A-Za-z0-9]{1,10}|--?[A-Za-z][^\s]*|(?:lervo|pnpm|npm|node|git|gh)\s.*)$/u;
/** Fences whose words are commands or prose rather than code names. */
const proseFences = new Set([
  "",
  "text",
  "txt",
  "bash",
  "sh",
  "shell",
  "zsh",
  "console",
  "markdown",
  "md",
]);
const MINIMUM_NAME_LENGTH = 4;
/** Shorter names are too often ordinary words, tool names, or fields of another system. */
const MINIMUM_CODE_NAME_LENGTH = 10;
const codeNameShape = /^(?:[A-Za-z][A-Za-z0-9]*[a-z][A-Z][A-Za-z0-9]*|[a-z]+(?:_[a-z0-9]+)+)$/u;
/** Words too common in code and documents to show that a change touched what a document names. */
const commonWords = new Set(
  (
    "this that with from have will when then than they them their there what which where while " +
    "into only also each must true false null undefined void none some more most other such " +
    "import export default const async await return function type interface class extends " +
    "string number boolean object array value values name names path paths file files line " +
    "lines code test tests docs apps packages src dist json yaml node lervo main index"
  ).split(" "),
);

/** A path from the repository's root, of plain segments: no glob, placeholder, or URL. */
const repositoryPathShape = /^[\w@.-]*\w[\w@.-]*(?:\/[\w@.-]*\w[\w@.-]*)+$/u;
/** The line, line range, or column a span adds to a path. */
const pathPosition = /:\d+(?:[-:]\d+)?$/u;

/** Hashes and revisions name content, not code. */
const hexadecimal = /^(?=.*\d)[0-9a-f]{7,}$/iu;

function words(text: string): string[] {
  return [...text.matchAll(wordPattern)]
    .map((match) => match[0])
    .filter(
      (word) =>
        word.length >= MINIMUM_NAME_LENGTH &&
        !commonWords.has(word.toLowerCase()) &&
        !hexadecimal.test(word),
    );
}

/** The document's lines without its fence markers, each with the kind of fence it stands in. */
function* documentLines(
  content: string,
): Generator<{ text: string; line: number; fence: "code" | "prose" | null }> {
  let fence: { marker: string; kind: "code" | "prose" } | null = null;
  for (const [index, text] of content.split(/\r?\n/u).entries()) {
    const opening = fencePattern.exec(text);
    if (opening === null) yield { text, line: index + 1, fence: fence?.kind ?? null };
    else if (fence === null)
      fence = {
        marker: opening[1]![0]!,
        kind: proseFences.has(opening[2]!.toLowerCase()) ? "prose" : "code",
      };
    else if (opening[1]![0] === fence.marker && opening[2] === "") fence = null;
  }
}

/**
 * The code names a document mentions: the words of its code spans and code fences, except spans
 * that are paths, file names, flags, or commands and fences of shell or prose, plus the
 * identifier-shaped words of its prose such as `camelCase` or `snake_case`. Common words are
 * left out. A change whose added or removed lines contain none of them touched nothing the
 * document names.
 */
export function documentNamedIdentifiers(content: string): Set<string> {
  const names = new Set<string>();
  for (const { text: line, fence } of documentLines(content)) {
    if (fence !== null) {
      if (fence === "code") for (const word of words(line)) names.add(word);
      continue;
    }
    for (const match of line.matchAll(inlineCodePattern))
      if (!locationSpan.test(match[2]!.trim()))
        for (const word of words(match[2]!)) names.add(word);
    for (const word of words(line.replace(inlineCodePattern, " ")))
      if (identifierShape.test(word)) names.add(word);
  }
  return names;
}

/** The document's names that appear in a change's added or removed lines, sorted. */
export function namesTouchedByChange(
  names: ReadonlySet<string>,
  changedLines: readonly string[],
): string[] {
  const touched = new Set<string>();
  for (const line of changedLines)
    for (const word of words(line)) if (names.has(word)) touched.add(word);
  return [...touched].sort();
}

const removalMarker =
  /\b(?:remov(?:e|ed|es|al|ing)|delet(?:e|ed|es|ion)|retir(?:e|ed|es|ing)|dropp(?:ed|ing)|no longer|replaced by)\b/iu;

/** A name of code or a repository path in a document, at every line that states it, in order. */
export interface DocumentCodeNameMention {
  name: string;
  lines: number[];
}

/** Whether a stated name is a repository path; a name of code never holds a slash. */
export const isRepositoryPathName = (name: string): boolean => name.includes("/");

/** The code name a whole code span states, with or without `()`, or null when it states none. */
function codeNameOf(span: string): string | null {
  const name = span.replace(/\(\)$/u, "");
  if (name.length < MINIMUM_CODE_NAME_LENGTH || !codeNameShape.test(name)) return null;
  // A record's ID ends in a hash: it names what is stored, not code.
  return hexadecimal.test(name.slice(name.lastIndexOf("_") + 1)) ? null : name;
}

/** The repository path a whole code span states, without its position, or null. */
function repositoryPathOf(span: string): string | null {
  const path = span.replace(pathPosition, "").replace(/\/$/u, "");
  return repositoryPathShape.test(path) ? path : null;
}

/**
 * The names a document states as current, each a whole code span: a camelCase or snake_case word
 * long enough that no other word is likely to share it, or a path from the repository's root. A
 * line that says something was removed or was so in the past states no current name.
 */
export function documentCodeNameMentions(content: string): DocumentCodeNameMention[] {
  const mentions = new Map<string, number[]>();
  for (const { text, line, fence } of documentLines(content)) {
    if (fence !== null || removalMarker.test(text) || isHistoricalReferenceLine(text)) continue;
    for (const match of text.matchAll(inlineCodePattern)) {
      const span = match[2]!.trim();
      const name = codeNameOf(span) ?? repositoryPathOf(span);
      if (name === null) continue;
      const lines = mentions.get(name);
      if (lines === undefined) mentions.set(name, [line]);
      else if (lines.at(-1) !== line) lines.push(line);
    }
  }
  return [...mentions].map(([name, lines]) => ({ name, lines }));
}

/**
 * Whether the document already records a removal: every line that names the removed path,
 * package, or command also says it was removed, deleted, retired, dropped, or replaced, such as
 * the ` (removed)` suffix the freshness path writes for a past fact (ADR-0463).
 */
export function documentRecordsRemoval(content: string, name: string): boolean {
  const lines = content.split(/\r?\n/u).filter((line) => line.includes(name));
  return lines.length > 0 && lines.every((line) => removalMarker.test(line));
}
