// What a document says of one file, and which of several documents to open first (ADR-1022). A
// document can be far longer than what it says of a file, so a reader needs the place and not only
// the name. Pure: the caller reads the bytes.
import { documentAdr } from "./relation-web-extraction.js";

/** Where a document first names a path. */
export interface DocumentPlace {
  /** One-based line that writes the path. */
  line: number;
  /** The words around the path in its paragraph, list item, or table row, on one line, cut at the bound. */
  words: string;
}

/** A document that names a file, with its place; null when these bytes do not write the path. */
export interface NamingDocument {
  path: string;
  place: DocumentPlace | null;
}

/** The documents that name a file, in the order to open them. */
export interface NamingDocuments {
  /** The first ones, each with its place. */
  first: readonly NamingDocument[];
  /** The paths of the rest, whose places were not looked for. */
  others: readonly string[];
}

/** A document's text, whose lines are counted once however many files are looked for in it. */
export interface DocumentText {
  readonly content: string;
  /** The one-based line `offset` stands on. */
  lineOf(offset: number): number;
}

export function documentText(content: string): DocumentText {
  let ends: number[] | null = null;
  return {
    content,
    lineOf(offset) {
      ends ??= lineEnds(content);
      // The first line end at or after the offset, by halves.
      let low = 0;
      let high = ends.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (ends[middle]! < offset) low = middle + 1;
        else high = middle;
      }
      return low + 1;
    },
  };
}

function lineEnds(content: string): number[] {
  const ends: number[] = [];
  for (let at = content.indexOf("\n"); at !== -1; at = content.indexOf("\n", at + 1)) ends.push(at);
  return ends;
}

const MAXIMUM_PLACE_CHARACTERS = 160;
/** What the words keep of the text after the path, however long the sentence before it is. */
const KEPT_AFTER_PATH_CHARACTERS = 60;
/** A line that begins a part of its own: a heading, a list item, or a table row. */
const PART_START = /^\s*(?:#{1,6} |[-*+] |\d+[.)] |\|)/u;
const PART_MARK = /^\s*(?:#{1,6} |[-*+] |\d+[.)] |\| *)/u;
const SENTENCE_END = /[.!?][)\]"'*_`]*\s+/gu;

const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");

/** The path itself, or a link to it from the document's folder; never part of a longer path. */
const naming = (path: string): RegExp =>
  new RegExp(`(?<![\\w./-])(?:\\.{0,2}/)*${escaped(path)}(?![\\w/-]|\\.\\w)`, "u");

/** One line of a text, by where it starts and ends. */
interface TextLine {
  start: number;
  end: number;
}

function lineAt(content: string, offset: number): TextLine {
  const end = content.indexOf("\n", offset);
  return {
    start: offset === 0 ? 0 : content.lastIndexOf("\n", offset - 1) + 1,
    end: end === -1 ? content.length : end,
  };
}

/** One line that writes a path, and where in the line the path stands. */
interface NamingLine extends TextLine {
  name: RegExpExecArray;
}

/**
 * The lines that write `path`, in order. Only lines that hold the path's characters are looked at,
 * so a long document costs one search and not a match for every line.
 */
function* namingLines(content: string, path: string): Generator<NamingLine> {
  const names = naming(path);
  let from = content.indexOf(path);
  while (from !== -1) {
    const line = lineAt(content, from);
    const name = names.exec(content.slice(line.start, line.end));
    if (name !== null) yield { ...line, name };
    from = content.indexOf(path, line.end);
  }
}

/** The part's text before the line, back to where the part begins or to more than is shown. */
function textBefore(content: string, line: TextLine): string {
  let start = line.start;
  while (start > 0 && line.start - start <= MAXIMUM_PLACE_CHARACTERS) {
    if (PART_START.test(content.slice(start, lineAt(content, start).end))) break;
    const previous = lineAt(content, start - 1);
    if (content.slice(previous.start, previous.end).trim() === "") break;
    start = previous.start;
  }
  return content.slice(start, line.start);
}

/** The part's text after the line, to where the part ends or to more than is shown. */
function textAfter(content: string, line: TextLine): string {
  let end = line.end;
  while (end < content.length && end - line.end <= MAXIMUM_PLACE_CHARACTERS) {
    const next = lineAt(content, end + 1);
    const text = content.slice(next.start, next.end);
    if (text.trim() === "" || PART_START.test(text)) break;
    end = next.end;
  }
  return content.slice(line.end, end);
}

const onOneLine = (text: string): string => text.replace(/\s+/gu, " ");

/** `before`, the path, and `after` within the bound, from the sentence that names the path. */
function wordsAround(before: string, name: string, after: string): string {
  const sentence = [...before.matchAll(SENTENCE_END)].at(-1);
  const lead = [...before.slice(sentence === undefined ? 0 : sentence.index + sentence[0].length)];
  const rest = [...after];
  const kept = Math.min(rest.length, KEPT_AFTER_PATH_CHARACTERS);
  const leadRoom = Math.max(0, MAXIMUM_PLACE_CHARACTERS - [...name].length - kept);
  const shownLead =
    lead.length <= leadRoom
      ? lead.join("")
      : `…${lead
          .slice(lead.length - Math.max(0, leadRoom - 1))
          .join("")
          .trimStart()}`;
  const words = [...`${shownLead}${name}${after}`.trim()];
  if (words.length <= MAXIMUM_PLACE_CHARACTERS) return words.join("");
  return `${words
    .slice(0, MAXIMUM_PLACE_CHARACTERS - 1)
    .join("")
    .trimEnd()}…`;
}

/** Where the document first names `path`, or null when it does not write it. */
function placeNaming({ content, lineOf }: DocumentText, path: string): DocumentPlace | null {
  const [line] = namingLines(content, path);
  if (line === undefined) return null;
  const { name } = line;
  const text = content.slice(line.start, line.end);
  const before = `${textBefore(content, line)}${text.slice(0, name.index)}`;
  const after = `${text.slice(name.index + name[0].length)}${textAfter(content, line)}`;
  return {
    line: lineOf(line.start),
    words: wordsAround(
      onOneLine(before.replace(PART_MARK, "")).trimStart(),
      name[0],
      onOneLine(after).trimEnd(),
    ),
  };
}

/**
 * What a reader of `content` sees where it speaks of `path`: every line that writes the path, with
 * the lines of its part that follow, to where the part ends or to more than a place's words hold.
 */
export function partsNaming(content: string, path: string): string[] {
  return Array.from(
    namingLines(content, path),
    (line) => `${content.slice(line.start, line.end)}${textAfter(content, line)}`,
  );
}

/**
 * The documents that name `path`, the ones to open first in front, with the places of the first
 * `shown`. A document that is no decision record says what holds now, so it comes before the
 * decisions, which come newest first: a later one may have changed an earlier one. Documents that
 * are no decision keep their order.
 */
export function namingDocuments(
  path: string,
  documents: readonly string[],
  read: (document: string) => DocumentText | null,
  shown: number,
): NamingDocuments {
  const ordered = documents
    .map((document) => {
      const text = read(document);
      const adr = documentAdr(document, text?.content ?? "");
      const decision = adr === null ? Number.POSITIVE_INFINITY : Number(adr);
      return { decision, document, text };
    })
    .sort((left, right) =>
      left.decision === right.decision ? 0 : right.decision > left.decision ? 1 : -1,
    );
  return {
    first: ordered.slice(0, shown).map(({ document, text }) => ({
      path: document,
      place: text === null ? null : placeNaming(text, path),
    })),
    others: ordered.slice(shown).map(({ document }) => document),
  };
}
