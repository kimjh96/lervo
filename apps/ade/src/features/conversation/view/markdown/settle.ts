// How a reply that still streams reads before its syntax closes (ADE motion, "A reply streams").
// The end of a streaming text is often half of something: `**bold` without its closing marks, a
// table's first row without the row that makes it a table, a list marker without its item. Drawn
// as written, each shows its raw marks and then snaps into its format when the rest arrives. This
// module rewrites only that end, as the text will read once the syntax closes, so the format is
// there from the first word. It never withholds a word: it adds closing marks, and it drops only
// marks that have nothing to mark yet.

import { cjkFriendlyMask } from "./cjk-emphasis";

/** A code fence's opening or closing line, which may sit in a quote or right after a list marker. */
const FENCE = /^(?:[\s>]|[-+*]\s|\d{1,9}[.)]\s)*(`{3,}|~{3,})/u;
const LEAF_START = /^\s*(?:[-+*]\s|\d{1,9}[.)]\s|#{1,6}\s|>|\|)/u;
const TABLE_ROW = /^ {0,3}\|/u;
const DELIMITER_SO_FAR = /^[\s|:-]*$/u;
const DELIMITER_ROW = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;
/**
 * A line of marks alone: a list marker without its item, a table's bar without its cell, or the
 * start of a rule or of a heading's underline.
 */
const BARE_MARKS = /^ {0,3}[-+*=_|]+ *$/u;
/** A list marker without its item, ordered ones included. */
const BARE_MARKER = /^ {0,3}(?:[-+*]|\d{1,9}[.)]) *$/u;
const SPACE = /\s/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const WORD = /[\p{L}\p{N}]/u;

/** The code fence still open at the end of `lines`, or null. */
function openFence(lines: readonly string[]): string | null {
  let open: string | null = null;
  for (const line of lines) {
    const fence = FENCE.exec(line)?.[1];
    if (fence === undefined) continue;
    if (open === null) open = fence;
    else if (fence.startsWith(open) && line.replace(/^[\s>]*/u, "").trimEnd() === fence)
      open = null;
  }
  return open;
}

/** The cells of a table row that may still be arriving. */
function cellCount(row: string): number {
  const inner = row.trim().replace(/^\|/u, "").replace(/\|$/u, "");
  return inner.split(/(?<!\\)\|/u).length;
}

/** The closing marks an inline text still owes, innermost first, and where the text ends. */
interface Inline {
  readonly text: string;
  readonly closers: string;
}

/** The index right after the run of `mark` that starts at `from`. */
function runEnd(text: string, from: number, mark: string): number {
  let end = from;
  while (text[end] === mark) end += 1;
  return end;
}

/** The end of the code span a run of `ticks` backticks opens at `from`, or -1 while it is open. */
function codeSpanEnd(text: string, from: number, ticks: number): number {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] !== "`") continue;
    const end = runEnd(text, at, "`");
    if (end - at === ticks) return end;
    at = end;
  }
  return -1;
}

/**
 * How the lexer reads a run of `mark` between `at` and `end`: whether it can open, whether it can
 * close, and whether it is refused, which is a run that reads as a closing one, right after
 * punctuation and right before a letter as in `**"x"**y`, and that CommonMark does not let close.
 * `sides` is the text as the lexer's emphasis rule reads the characters beside its runs, so a run
 * beside CJK text opens and closes here exactly where it does in the final text. The ends of the
 * text count as whitespace. A run opens before punctuation unless a letter or a digit stands
 * before it, which is how marked reads CommonMark's rule.
 */
function flanking(sides: string, at: number, end: number, mark: string) {
  const before = [...sides.slice(Math.max(0, at - 2), at)].at(-1);
  const after =
    end < sides.length ? String.fromCodePoint(sides.codePointAt(end) ?? 0x20) : undefined;
  // marked reads `~` beside asterisks as a letter, so strikethrough nests inside emphasis.
  const marks = (side: string) => PUNCTUATION.test(side) && !(mark === "*" && side === "~");
  const spaceBefore = before === undefined || SPACE.test(before);
  const spaceAfter = after === undefined || SPACE.test(after);
  const punctuationBefore = before !== undefined && marks(before);
  const punctuationAfter = after !== undefined && marks(after);
  const closes = !spaceBefore && (!punctuationBefore || spaceAfter || punctuationAfter);
  return {
    opens: !spaceAfter && (!punctuationAfter || before === undefined || !WORD.test(before)),
    closes,
    refused: !spaceBefore && !closes,
  };
}

/** Emphasis or strikethrough that is open: its mark and how many of it still wait to close. */
interface Open {
  readonly mark: string;
  /** How long its run was when it opened. */
  readonly length: number;
  count: number;
  /**
   * Whether the stream draws it as closed. One asterisk is often no emphasis at all, as in
   * `x*y` or `*.ts`, and closing it would slant the rest of the paragraph, so it is drawn closed
   * only at a word's start, before a letter. It still closes when its closing mark arrives.
   */
  readonly drawn: boolean;
}

/**
 * Reads the run of `mark` between `at` and `end` against what is `open`, as the lexer pairs
 * runs: it closes the nearest open run of its mark, which ends everything opened inside that
 * one, and what it has left may open. Returns how many of its marks did neither at the very end
 * of the text, where they close nothing whole and have nothing to mark yet.
 */
function readRun(open: Open[], text: string, sides: string, at: number, end: number): number {
  const mark = text.charAt(at);
  let marks = end - at;
  const { opens, closes, refused } = flanking(sides, at, end, mark);
  const nearest = open.findLastIndex((run) => run.mark === mark);
  // A run refused as the close of the run open before it closes nothing in the final text
  // either, so the pair reads as written there; nothing is owed for it.
  if (refused && nearest === open.length - 1 && open[nearest]?.count === marks) {
    open.pop();
    return 0;
  }
  // Each pass closes the nearest open run of this mark, looking past open runs of the other mark,
  // which end with it, as CommonMark does.
  const nearestOpen = () => open.findLastIndex((run) => run.mark === mark);
  for (let last = nearest; closes && marks > 0 && last >= 0; last = nearestOpen()) {
    const run = open[last];
    if (run === undefined) break;
    // CommonMark's rule of three: a run that could also open closes no run whose length makes
    // their sum a multiple of three, unless both lengths are multiples of three.
    if (opens && run.length % 3 !== 0 && (run.length + end - at) % 3 === 0) break;
    open.length = last + 1;
    const used = Math.min(marks, run.count);
    run.count -= used;
    marks -= used;
    if (run.count === 0) open.pop();
  }
  if (end === text.length) return marks;
  const worded = !WORD.test(text[at - 1] ?? " ") && WORD.test(text[end] ?? " ");
  if (opens && mark === "~" && marks >= 2) open.push({ mark, length: 2, count: 2, drawn: true });
  if (opens && mark === "*" && marks > 0)
    open.push({ mark, length: marks, count: marks, drawn: marks > 1 || worded });
  return 0;
}

/**
 * Closes a link whose address is still arriving. Returns the index after a whole link, the
 * closed text when the address is open, or null when `from` starts no link.
 */
function link(text: string, from: number): number | Inline | null {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === "[") depth += 1;
    else if (text[at] === "]" && (depth -= 1) === 0) {
      if (text[at + 1] !== "(") return null;
      const end = text.indexOf(")", at + 2);
      return end === -1 ? { text, closers: ")" } : end + 1;
    }
  }
  return null;
}

/**
 * Reads one piece of inline text that may stop mid-syntax and returns it with the marks that
 * close what it opened: strong, emphasis, strikethrough, a code span, and a link's address. Marks
 * at the very end that open nothing yet, or that are half of a closing run, are dropped.
 */
function closeInline(text: string): Inline {
  const sides = cjkFriendlyMask(text);
  const open: Open[] = [];
  const owed = () =>
    open
      .filter((run) => run.drawn)
      .reverse()
      .map((run) => run.mark.repeat(run.count))
      .join("");
  for (let at = 0; at < text.length;) {
    const mark = text[at];
    if (mark === "\\") {
      at += 2;
    } else if (mark === "`") {
      const end = runEnd(text, at, "`");
      const closed = codeSpanEnd(text, end, end - at);
      if (closed !== -1) {
        at = closed;
        continue;
      }
      const code = text.slice(end).replace(/`+$/u, "");
      // A code span holds its text as written, so nothing after its marks is read as syntax.
      if (code.trim() === "") return { text: text.slice(0, at), closers: owed() };
      return { text: text.slice(0, end) + code, closers: text.slice(at, end) + owed() };
    } else if (mark === "[") {
      const found = link(text, at);
      if (found === null) at += 1;
      else if (typeof found === "number") at = found;
      else return { text: found.text, closers: found.closers + owed() };
    } else if (mark === "*" || mark === "~") {
      const end = runEnd(text, at, mark);
      const dangling = readRun(open, text, sides, at, end);
      if (dangling > 0) return { text: text.slice(0, end - dangling), closers: owed() };
      at = end;
    } else {
      at += 1;
    }
  }
  return { text, closers: owed() };
}

/** `text` with its closing marks, which sit before its trailing whitespace so they still close. */
function closed(text: string): string {
  const inline = closeInline(text);
  const end = inline.text.trimEnd();
  return inline.closers === "" ? inline.text : end + inline.closers + inline.text.slice(end.length);
}

/** How many lines back one piece of inline text is read; marks left open farther up stay as written. */
const LEAF_LINES = 8;

/** Where the last `count` lines of `text` start. */
function lastLinesStart(text: string, count: number): number {
  let start = text.length;
  for (let line = 0; line < count && start > 0; line += 1)
    start = text.lastIndexOf("\n", start - 2) + 1;
  return start;
}

/** Which of `lines` begins the last piece of inline text: the line that starts its leaf. */
function lastLeaf(lines: readonly string[]): number {
  let start = lines.length - 1;
  while (start > 0 && !LEAF_START.test(lines[start] ?? "") && !FENCE.test(lines[start - 1] ?? ""))
    start -= 1;
  return start;
}

/** A table row whose last cell, the one still arriving, has its inline syntax closed. */
function closedCell(row: string): string {
  const bar = row.search(/(?<!\\)\|[^|]*$/u);
  return bar === -1 ? closed(row) : row.slice(0, bar + 1) + closed(row.slice(bar + 1));
}

/**
 * A table's first rows as a table, or null when `block` is no table or needs no change. Markdown
 * makes a table only once the row under the header arrives, so until then the header would show
 * as text with its bars; that row is supplied here, with as many columns as the header has so
 * far. `arriving` says the block's last line has not ended.
 */
function tableSoFar(block: readonly string[], arriving: boolean): string[] | null {
  const [header, delimiter, ...rows] = block;
  if (header === undefined || !TABLE_ROW.test(header)) return null;
  const supplied = `|${" --- |".repeat(cellCount(header))}`;
  if (delimiter === undefined) return [arriving ? closedCell(header) : header, supplied];
  if (rows.length === 0 && arriving && DELIMITER_SO_FAR.test(delimiter)) return [header, supplied];
  const last = rows.pop();
  if (!DELIMITER_ROW.test(delimiter) || last === undefined || !arriving) return null;
  return [header, delimiter, ...rows, closedCell(last)];
}

/**
 * The end of a streaming reply as it will read once its open syntax closes. `tail` starts at a
 * block's start; only its last block changes, and only where its syntax is still open. It reads
 * the last block's first lines and its last few, so a long block costs no more than a short one,
 * except that a text with a code fence is read through once to tell whether the fence is open.
 */
export function settleTail(tail: string): string {
  const lineStart = tail.lastIndexOf("\n") + 1;
  // The line still arriving; a line that has ended reads as Markdown says.
  const last = tail.slice(lineStart);
  const fence = tail.includes("```") || tail.includes("~~~") ? openFence(tail.split("\n")) : null;
  if (fence !== null) {
    // A closing fence that is still arriving is not code.
    const closing = last.trim();
    const partial = closing !== "" && closing.length < fence.length && fence.startsWith(closing);
    return partial ? tail.slice(0, lineStart) : tail;
  }
  const bare = BARE_MARKS.test(last);
  const read = bare ? tail.slice(0, lineStart) : tail;
  const arriving = !bare && last.trim() !== "";
  if (!arriving && !read.endsWith("\n")) return read;
  // The last block is what follows the last blank line; after a blank line, nothing is open.
  const body = arriving ? read : read.slice(0, -1);
  if (body === "" || body.endsWith("\n")) return read;
  const blank = body.lastIndexOf("\n\n");
  const before = blank === -1 ? "" : body.slice(0, blank + 2);
  const block = body.slice(before.length);
  const end = arriving ? "" : "\n";
  if (TABLE_ROW.test(block)) {
    const table = tableSoFar(block.split("\n"), arriving);
    if (table !== null) return before + table.join("\n") + end;
  }
  if (!arriving) return read;
  const leafLines = lastLinesStart(block, LEAF_LINES);
  const lines = block.slice(leafLines).split("\n");
  const leaf = lastLeaf(lines);
  const kept = lines.slice(0, leaf).map((line) => `${line}\n`);
  const settled =
    before + block.slice(0, leafLines) + kept.join("") + closed(lines.slice(leaf).join("\n"));
  // Dropping a mark that marks nothing yet can leave a list marker alone, as in `- **`. The lexer
  // reads such a line differently from one text to the next, so it goes too.
  const lineAt = settled.lastIndexOf("\n") + 1;
  const line = settled.slice(lineAt);
  return BARE_MARKS.test(line) || BARE_MARKER.test(line) ? settled.slice(0, lineAt) : settled;
}
