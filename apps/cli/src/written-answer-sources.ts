// ADR-1013: the files the review of an answered break is given: the documents its rule names, the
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

/** A file whole, or its start and the text around each place `quote` stands. */
export function placeSource(path: string, text: string, quote: string): OwnerRuleWrittenSource {
  if (text.length <= FILE_CHARACTERS) return { path, text, cut: false };
  const places: number[] = [];
  for (
    let at = text.indexOf(quote);
    at >= 0 && places.length < SHOWN_PLACES;
    at = text.indexOf(quote, at + quote.length)
  )
    places.push(at);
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
