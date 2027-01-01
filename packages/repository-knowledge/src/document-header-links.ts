import { parseDocumentHeader, type DocumentHeaderTarget } from "./document-header-grammar.js";

interface HeaderRelations {
  /** Each relation the header states, as one comparable text. */
  keys: ReadonlySet<string>;
  /**
   * The document without the lines that state them, nor the empty line a first one brings. The
   * status line stays: it says more.
   */
  rest: string;
  /** The lines that state the relations, whole: their notes say what a relation is about. */
  stated: readonly string[];
}

function headerRelations(path: string, content: string): HeaderRelations {
  const { statusLine, targets } = parseDocumentHeader({ path, content });
  const key = ({ relation, direction, target, part }: DocumentHeaderTarget) =>
    JSON.stringify([relation, direction, target, part ?? null]);
  const stating = new Set(targets.map(({ line }) => line).filter((line) => line !== statusLine));
  const lines = content.split(/\r?\n/u);
  return {
    stated: lines.filter((_, index) => stating.has(index + 1)),
    keys: new Set(targets.map(key)),
    rest: lines
      .filter((_, index) => !stating.has(index + 1))
      .join("\n")
      .replace(/\n{3,}/gu, "\n\n"),
  };
}

/**
 * Whether `current` already states every relation `proposed` adds to the header of `base`, and
 * `proposed` changes nothing else (ADR-1181). Two edits that name the same record on one header line
 * conflict as text, although neither holds anything the other lacks. A relation the proposal takes
 * away, a line of `base` it says in other words, or any other changed line, is not judged here.
 */
export function headerRelationsHeld(input: {
  path: string;
  base: string;
  proposed: string;
  current: string;
}): boolean {
  const base = headerRelations(input.path, input.base);
  const proposed = headerRelations(input.path, input.proposed);
  if (base.rest !== proposed.rest) return false;
  if (!base.stated.every((line) => proposed.stated.includes(line))) return false;
  const current = headerRelations(input.path, input.current).keys;
  const added = [...proposed.keys].filter((key) => !base.keys.has(key));
  return (
    added.length > 0 &&
    added.every((key) => current.has(key)) &&
    [...base.keys].every((key) => proposed.keys.has(key))
  );
}
