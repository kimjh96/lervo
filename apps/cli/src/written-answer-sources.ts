// ADR-1020: the files the review of an answered break is given: the documents its rule names, the
// file it stands in, and those the agent named. A file is given whole or in part, and the part says
// so; one that cannot be read, or that lies outside the checkout, is named as not read.
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { OwnerRuleWrittenSource } from "@lervo/repository-knowledge";

/** The most documents of a rule, and the most characters of each document or shown file. */
const DOCUMENTS = 3;
const DOCUMENT_CHARACTERS = 12_000;
const FILE_CHARACTERS = 24_000;
/** The most places of a quote shown in a file too long to give whole; more would leave each no context. */
const SHOWN_PLACES = 8;
/** The largest file read for a review. */
const MAXIMUM_FILE_BYTES = 4 * 1024 * 1024;
/** The most characters around a place of the text its commit wrote. */
const WRITTEN_CHARACTERS = 3_000;
const CUT_MARK = "\n[…]\n";

/** The text of a regular file inside `root`; null when it is none, or cannot be read. */
export async function checkoutText(root: string, path: string): Promise<string | null> {
  try {
    const [base, target] = await Promise.all([realpath(root), realpath(resolve(root, path))]);
    const within = relative(base, target);
    if (within === "" || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within))
      return null;
    const file = await stat(target);
    return file.isFile() && file.size <= MAXIMUM_FILE_BYTES ? await readFile(target, "utf8") : null;
  } catch {
    return null;
  }
}

const startOf = (path: string, text: string): OwnerRuleWrittenSource => ({
  path,
  text: text.slice(0, DOCUMENT_CHARACTERS),
  cut: text.length > DOCUMENT_CHARACTERS,
});

interface FileLine {
  readonly at: number;
  readonly line: string;
}

/** The lines of `text` that stand in it once, by what they say, each with where it starts. */
function linesStandingOnce(text: string): Map<string, FileLine> {
  const lines = new Map<string, FileLine>();
  const often = new Set<string>();
  let at = 0;
  for (const whole of text.split("\n")) {
    const line = whole.trim();
    if (lines.has(line)) often.add(line);
    lines.set(line, { at, line });
    at += whole.length + 1;
  }
  for (const line of ["", ...often]) lines.delete(line);
  return lines;
}

/**
 * Where `quote` stood in `text`, which no longer holds it: the nearest lines before and after it in
 * the file as it was `written` that both files hold once. None when nothing there says it.
 */
function placesLeft(text: string, written: string, quote: string): number[] {
  const start = written.indexOf(quote);
  if (start < 0) return [];
  const now = linesStandingOnce(text);
  const kept = [...linesStandingOnce(written).values()].filter(({ line }) => now.has(line));
  const before = kept.filter(({ at, line }) => at + line.length <= start).at(-1);
  const after = kept.find(({ at }) => at >= start + quote.length);
  return [before, after]
    .flatMap((found) => (found === undefined ? undefined : now.get(found.line)) ?? [])
    .map(({ at }) => at)
    .sort((one, other) => one - other);
}

/**
 * A file whole, or its start and the text around each place `quote` stands. Where it stands nowhere
 * any more, the file as it was `written` tells the place it was taken from.
 */
export function placeSource(
  path: string,
  text: string,
  quote: string,
  written: string | null = null,
): OwnerRuleWrittenSource {
  if (text.length <= FILE_CHARACTERS) return { path, text, cut: false };
  const places: number[] = [];
  for (
    let at = text.indexOf(quote);
    at >= 0 && places.length < SHOWN_PLACES;
    at = text.indexOf(quote, at + quote.length)
  )
    places.push(at);
  if (places.length === 0 && written !== null) places.push(...placesLeft(text, written, quote));
  // The start names what the file is and what it imports.
  const share = Math.floor(FILE_CHARACTERS / (places.length + 1));
  const windows = [
    [0, share],
    ...places.map((at) => {
      const from = Math.max(0, at - Math.floor(Math.max(0, share - quote.length) / 2));
      return [from, from + share];
    }),
  ];
  let reached = 0;
  const parts = windows.map(([from = 0, until = 0]) => {
    const part = text.slice(Math.max(from, reached), until);
    const gap = from > reached ? CUT_MARK : "";
    reached = Math.max(reached, until);
    return `${gap}${part}`;
  });
  return { path, text: `${parts.join("")}${reached < text.length ? CUT_MARK : ""}`, cut: true };
}

/** The text around the first place of `quote`; the start where `text` does not hold it. */
export function textAround(text: string, quote: string): string {
  const before = Math.floor(Math.max(0, WRITTEN_CHARACTERS - quote.length) / 2);
  const from = Math.max(0, text.indexOf(quote) - before);
  return text.slice(from, from + WRITTEN_CHARACTERS);
}

/** The rule's documents and the files the agent named, and the paths of either not read. */
export async function answerSources(
  root: string,
  documents: readonly string[],
  see: readonly string[],
): Promise<{
  documents: OwnerRuleWrittenSource[];
  shown: OwnerRuleWrittenSource[];
  notRead: string[];
}> {
  const notRead = [...documents.slice(DOCUMENTS)];
  const read = async (paths: readonly string[]) => {
    const texts = await Promise.all(paths.map((path) => checkoutText(root, path)));
    return paths.flatMap((path, index) => {
      const text = texts[index];
      if (typeof text === "string") return [startOf(path, text)];
      notRead.push(path);
      return [];
    });
  };
  return { documents: await read(documents.slice(0, DOCUMENTS)), shown: await read(see), notRead };
}
