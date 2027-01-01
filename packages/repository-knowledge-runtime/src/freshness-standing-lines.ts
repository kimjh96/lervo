// The lines of a changed file around a name of a document, as they stand now (ADR-1218). A name for
// which no changed place was found may have one all the same, so nobody says that it did not change:
// whoever judges a statement about it reads the lines.
import { linesWith } from "./freshness-changed-places.js";
import { spokenWords } from "./freshness-spoken-words.js";

/** The lines of the file around the one that has the name. */
export interface FreshnessStandingLines {
  name: string;
  /** How many lines of the file have the name; `text` is around one of them. */
  lines: number;
  /** Each line behind its one-based number. */
  text: string;
}

/** What a name is about stands on its line or below it far more often than above. */
const LINES_ABOVE = 1;
const LINES_BELOW = 6;
const LINE_LETTERS = 120;
/** A name that is on more lines than this is compared on the first of them. */
const COMPARED_LINES = 20;

const cut = (line: string) => {
  const letters = [...line.trimEnd()];
  return letters.length <= LINE_LETTERS
    ? letters.join("")
    : `${letters.slice(0, LINE_LETTERS).join("")}…`;
};

/**
 * The lines around each of `names` that `file` has. Of the places where a name stands the one is
 * taken whose lines share the most `words` with the document.
 */
export function standingLines(
  file: readonly string[],
  names: readonly string[],
  words: readonly string[],
): FreshnessStandingLines[] {
  const find = linesWith(file);
  const spoken = words.map(spokenWords);
  const around = (at: number) =>
    file.slice(Math.max(0, at - LINES_ABOVE), at + LINES_BELOW + 1).map(cut);
  const shared = (at: number) => {
    const said = around(at).map(spokenWords).join("");
    return spoken.filter((word) => said.includes(word)).length;
  };
  return names.flatMap((name) => {
    const found = find(name);
    if (found.length === 0) return [];
    const [best] = found
      .slice(0, COMPARED_LINES)
      .map((at) => ({ at, shared: shared(at) }))
      .sort((left, right) => right.shared - left.shared || left.at - right.at);
    const first = Math.max(0, best!.at - LINES_ABOVE) + 1;
    const text = around(best!.at).map((line, index) => `${first + index}| ${line}`);
    return [{ name, lines: found.length, text: text.join("\n") }];
  });
}
