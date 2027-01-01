// Which lines of a file are about a name that stands on one of them (ADR-1218): an entry often
// writes its name on one line and its value on another that is not indented deeper.

/** How far from the line of a name its block is followed. What goes on longer is a list of peers. */
const MAXIMUM_BLOCK_LINES = 40;
/** The lines of a list of peers that may still be about the name between them. */
const PEER_LINES = 3;
/** A comment's inner lines stand one column deeper than its first and than the code below it. */
const SAME_COLUMN = 1;
const TAB_COLUMNS = 4;

interface Line {
  blank: boolean;
  /** The column its content starts at, behind the dash of a list item. */
  column: number;
  /** Whether it begins a list item, which is an entry of its own. */
  item: boolean;
  heading: boolean;
}

function readLine(text: string, markdown: boolean): Line {
  const [, space = "", dash = ""] = /^(\s*)(-\s+)?/u.exec(text)!;
  return {
    blank: text.trim() === "",
    column: (space + dash).replaceAll("\t", " ".repeat(TAB_COLUMNS)).length,
    item: dash !== "",
    heading: markdown && /^#{1,6} /u.test(text),
  };
}

export interface NameBlock {
  /** The zero-based lines of the block beside the one the name stands on. */
  lines: number[];
  /** False when the block goes on behind what was followed: only the lines next to it are told. */
  whole: boolean;
}

/**
 * For the lines of a file, the block of the zero-based line `at`: the lines around it up to a blank
 * line, one that is indented less, or another list item. A line with deeper lines below it is the
 * head of those, and they are its block.
 */
export function nameBlocks(path: string, texts: readonly string[]): (at: number) => NameBlock {
  const markdown = /\.mdx?$/iu.test(path);
  const lines = texts.map((text) => readLine(text, markdown));
  const head = (at: number) => {
    const next = lines[at + 1];
    return next !== undefined && !next.blank && next.column > lines[at]!.column + SAME_COLUMN;
  };
  return (at) => {
    const { column } = lines[at]!;
    const below = head(at);
    const ends = ({ blank, column: other, heading }: Line) =>
      heading ||
      (below ? !blank && other <= column + SAME_COLUMN : blank || other < column - SAME_COLUMN);
    const begins = ({ item, column: other }: Line) => item && other <= column;
    const found: number[] = [];
    let whole = true;
    const follow = (step: 1 | -1) => {
      for (let line = at + step; line >= 0 && line < lines.length; line += step) {
        // Downward another item ends the block; upward the item that holds the line begins it.
        if (ends(lines[line]!) || begins(lines[step === 1 ? line : line + 1]!)) return;
        if (Math.abs(line - at) > MAXIMUM_BLOCK_LINES) {
          whole = false;
          return;
        }
        found.push(line);
      }
    };
    follow(1);
    if (!below) follow(-1);
    return {
      whole,
      lines: whole ? found : found.filter((line) => Math.abs(line - at) <= PEER_LINES),
    };
  };
}
