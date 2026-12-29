// What a document says of one file, and which of several documents to open first (ADR-1022). A
// document can be far longer than what it says of a file, so a reader needs the place and not only
// the name. Pure: the caller reads the bytes.
import { documentAdr } from "./relation-web-extraction.js";

/** Where a document first names a path. */
export interface DocumentPlace {
  /** One-based line where the paragraph, list item, or table row that names the path begins. */
  line: number;
  /** How that part begins, on one line, cut at the bound. */
  words: string;
}

/** A document that names a file, with its place; null when these bytes do not write the path. */
export interface NamingDocument {
  path: string;
  place: DocumentPlace | null;
}

const MAXIMUM_PLACE_CHARACTERS = 160;
/** A line that begins a part of its own: a heading, a list item, or a table row. */
const PART_START = /^\s*(?:#{1,6} |[-*+] |\d+[.)] |\|)/u;
const PART_MARK = /^\s*(?:#{1,6} |[-*+] |\d+[.)] |\| *)/u;

const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");

/** The path itself, or a link to it from the document's folder; never part of a longer path. */
const naming = (path: string): RegExp =>
  new RegExp(`(?<![\\w./-])(?:\\.{0,2}/)*${escaped(path)}(?![\\w/-]|\\.\\w)`, "u");

function cut(text: string): string {
  const characters = [...text];
  if (characters.length <= MAXIMUM_PLACE_CHARACTERS) return text;
  return `${characters
    .slice(0, MAXIMUM_PLACE_CHARACTERS - 1)
    .join("")
    .trimEnd()}…`;
}

/** Where `content` first names `path`, or null when it does not write it. */
export function placeNaming(content: string, path: string): DocumentPlace | null {
  if (!content.includes(path)) return null;
  const lines = content.split(/\r?\n/u);
  const names = naming(path);
  const named = lines.findIndex((line) => names.test(line));
  if (named === -1) return null;
  let start = named;
  while (start > 0 && !PART_START.test(lines[start]!) && lines[start - 1]!.trim() !== "")
    start -= 1;
  const part: string[] = [];
  for (let at = start; at < lines.length && lines[at]!.trim() !== ""; at += 1) {
    if (at > start && PART_START.test(lines[at]!)) break;
    part.push(lines[at]!.trim());
  }
  const words = part.join(" ").replace(PART_MARK, "").replace(/\s+/gu, " ").trim();
  return { line: start + 1, words: cut(words) };
}

/**
 * The documents that name `path`, the one to open first in front. A document that is no decision
 * record says what holds now, so it comes before the decisions, which come newest first: a later
 * one may have changed an earlier one. Documents that are no decision keep their order.
 */
export function namingDocuments(
  path: string,
  documents: readonly string[],
  read: (document: string) => string | null,
): NamingDocument[] {
  const found = documents.map((document) => {
    const content = read(document);
    const adr = documentAdr(document, content ?? "");
    return {
      decision: adr === null ? Number.POSITIVE_INFINITY : Number(adr),
      document: {
        path: document,
        place: content === null ? null : placeNaming(content, path),
      },
    };
  });
  return found
    .sort((left, right) =>
      left.decision === right.decision ? 0 : right.decision > left.decision ? 1 : -1,
    )
    .map(({ document }) => document);
}
