// The height a conversation row is counted as before it is measured (conversation-scroll.md). It
// reads a message line by line, without parsing its Markdown, because every row not yet measured
// is estimated at once. Its sizes are what `Conversation.module.css`, `renderers.module.css`, and
// `Markdown.module.css` draw. A line is a whole number of pixels tall, because the WebKit of macOS
// rounds a line's height down to one, whatever the style asks for.
import type { ConversationItem } from "@lervo/session-host-contract";

import { followedKind, showsNothing } from "../model/shown-items";
import { type Face, type Run, type TextWidth, widestWord, wrappedLines } from "./wrapped-lines";

/** The room above a row (`--row-room`), by what the row is and what it follows. */
const ROOM_PX = { first: 14, message: 28, answer: 20, run: 4 };
/** A closed tool line. */
const TOOL_LINE_PX = 22;
/** A row of any other kind, such as a notice or a question, with the room above it. */
const OTHER_ROW_PX = 72;

/** The list at its full width, and the room it keeps on each side of a narrower view. */
const LIST = { fullPx: 720, sidePx: 32 };
/** The owner's bubble: the share of the list its words get, the room over and under them, and one line. */
const BUBBLE = { share: 0.8, roomPx: 20, linePx: 23 };
/** A reply's text: one line, the room between blocks, and between the items of a list. */
const REPLY = { linePx: 24, blockGapPx: 12, itemGapPx: 4, indentPx: 20 };
/** The room inline code keeps on each side. */
const INLINE_CODE_SIDE_PX = 4;
/** A code block, whose long lines scroll instead of wrapping. */
const CODE = { roomPx: 24, linePx: 22 };
/** A table's row: what it keeps around its text, and a line of that text. */
const TABLE = { rowRoomPx: 13, linePx: 17, cellSidePx: 10 };

const FENCE = /^\s*(?:`{3,}|~{3,})/u;
const HEADING = /^(#{1,6})\s+/u;
const LIST_ITEM = /^(\s*)(?:[-+*]|\d{1,9}[.)])\s+/u;
const TABLE_ROW = /^\s*\|/u;
const TABLE_DELIMITER = /^\s*\|[\s|:-]+$/u;
/** A link, which draws its text alone. */
const LINK = /\[([^\]]*)\]\([^)\s]*\)/gu;
/** The marks that style the text between them. */
const STYLED = /`([^`]+)`|\*\*(.+?)\*\*/gu;

/** How wide the list lies in a view `viewPx` wide. */
export function listWidth(viewPx: number): number {
  return Math.min(LIST.fullPx, viewPx - 2 * LIST.sidePx);
}

/** The list's full width, which it has until its view is measured. */
export const FULL_LIST_PX = LIST.fullPx;

/** The height of the row of `items[index]` in a list `listPx` wide. */
export type RowEstimate = (
  items: readonly ConversationItem[],
  index: number,
  over: ReadonlySet<string>,
  listPx: number,
) => number;

/**
 * Estimates rows by the widths `width` tells. The virtual list moves the scroll by what each
 * estimate missed when a row above the reader mounts, and in WebKit it holds that move while the
 * wheel turns: what the rows passed in one turn missed together pulls the reader back at the list's
 * top. So the words are wrapped as they will be drawn, once for each item and width. A row that
 * shows nothing is 0 px tall.
 */
export function rowEstimate(width: TextWidth): RowEstimate {
  const kept = new WeakMap<ConversationItem, { listPx: number; height: number }>();
  const textHeight = (item: ConversationItem, listPx: number, count: () => number) => {
    const known = kept.get(item);
    if (known?.listPx === listPx) return known.height;
    const height = count();
    kept.set(item, { listPx, height });
    return height;
  };
  return (items, index, over, listPx) => {
    const item = items[index];
    if (item === undefined || showsNothing(item, over)) return 0;
    const room = roomAbove(item.kind, followedKind(items, index, over));
    if (item.kind === "tool_activity") return room + TOOL_LINE_PX;
    if (item.kind === "user_message")
      return room + textHeight(item, listPx, () => bubbleHeight(item.text, listPx, width));
    if (item.kind === "agent_message")
      return room + textHeight(item, listPx, () => replyHeight(item.text, listPx, width));
    return OTHER_ROW_PX;
  };
}

type Kind = ConversationItem["kind"];

function roomAbove(kind: Kind, follows: Kind | undefined): number {
  if (follows === undefined) return ROOM_PX.first;
  if (kind === "tool_activity" && follows === "tool_activity") return ROOM_PX.run;
  return kind === "user_message" && follows !== "tool_activity" ? ROOM_PX.message : ROOM_PX.answer;
}

/**
 * The owner's words, which keep every line break they were written with. The bubble's widest is
 * its words' own width: the room beside them (`padding-inline`) lies outside it.
 */
function bubbleHeight(text: string, listPx: number, width: TextWidth): number {
  const roomPx = listPx * BUBBLE.share;
  const lines = text
    .split("\n")
    .reduce((sum, line) => sum + wrappedLines([{ text: line, face: "body" }], roomPx, width), 0);
  return BUBBLE.roomPx + lines * BUBBLE.linePx;
}

/** What the line before belongs to: a blank line and a closed fence end their block. */
type Block = "none" | "text" | "heading" | "list" | "table" | "code";

/** A reply's blocks: paragraphs, headings, lists, tables, and code, each by its lines and room. */
function replyHeight(text: string, listPx: number, width: TextWidth): number {
  let height = 0;
  let block = "none" as Block;
  let drawn = false;
  let table: string[] = [];
  /** The room before the text of each list item that the one being read lies in. */
  let indents: number[] = [];
  const enter = (next: Block): boolean => {
    if (block === next) return false;
    if (drawn) height += REPLY.blockGapPx;
    drawn = true;
    block = next;
    return true;
  };
  const endTable = () => {
    if (table.length > 0) height += tableHeight(table, listPx, width);
    table = [];
  };
  const addLines = (line: string, face: Face, roomPx: number) => {
    height += wrappedLines(runsOf(line, face), roomPx, width) * REPLY.linePx;
  };
  for (const line of text.split("\n")) {
    const heading = HEADING.exec(line);
    const item = LIST_ITEM.exec(line);
    if (block === "code" || !TABLE_ROW.test(line)) endTable();
    if (FENCE.test(line)) {
      if (block === "code") block = "none";
      else if (enter("code")) height += CODE.roomPx;
    } else if (block === "code") height += CODE.linePx;
    else if (line.trim() === "") block = "none";
    else if (TABLE_ROW.test(line)) {
      enter("table");
      if (!TABLE_DELIMITER.test(line)) table.push(line);
    } else if (heading !== null) {
      block = "none";
      enter("heading");
      addLines(line.slice(heading[0].length), heading[1] === "#" ? "title" : "heading", listPx);
    } else if (item !== null) {
      const indent = (item[1] ?? "").length;
      if (enter("list")) indents = [];
      const around = indents.filter((outer) => outer < indent);
      // The first item of a list inside another starts right under the words of its item.
      if (indents.length > 0 && around.length < indents.length) height += REPLY.itemGapPx;
      indents = [...around, indent];
      addLines(line.slice(item[0].length), "body", listPx - indents.length * REPLY.indentPx);
    } else {
      if (block !== "list") enter("text");
      addLines(line, "body", listPx);
    }
  }
  endTable();
  return drawn ? height : REPLY.linePx;
}

/** A line's text by the face each part is drawn in, without the marks that style it. */
function runsOf(line: string, face: Face): Run[] {
  const text = line.replace(LINK, "$1");
  const runs: Run[] = [];
  let from = 0;
  for (const match of text.matchAll(STYLED)) {
    if (match.index > from) runs.push({ text: text.slice(from, match.index), face });
    const [whole, code, strong = ""] = match;
    if (code !== undefined) runs.push({ text: code, face: "code", sidePx: INLINE_CODE_SIDE_PX });
    else runs.push(...runsOf(strong, "strong"));
    from = match.index + whole.length;
  }
  if (from < text.length) runs.push({ text: text.slice(from), face });
  return runs;
}

/** A table's rows, each as tall as its tallest cell. */
function tableHeight(rows: readonly string[], listPx: number, width: TextWidth): number {
  const cells = rows.map((row, at) =>
    row
      .trim()
      .replace(/^\||\|$/gu, "")
      .split("|")
      .map((cell) => runsOf(cell.trim(), at === 0 ? "cellHead" : "cell")),
  );
  const columns = columnWidths(cells, listPx, width);
  return cells.reduce((sum, row) => {
    const lines = row.map((cell, at) => wrappedLines(cell, columns[at] ?? 0, width));
    return sum + TABLE.rowRoomPx + Math.max(1, ...lines) * TABLE.linePx;
  }, 0);
}

/**
 * The room each column has for its text, as the browser shares a table's width: what the longest
 * cells need while that fits, and otherwise a share by that length, and never under a whole word.
 */
function columnWidths(
  rows: readonly (readonly Run[][])[],
  listPx: number,
  width: TextWidth,
): readonly number[] {
  const sides = 2 * TABLE.cellSidePx;
  const longest: number[] = [];
  const least: number[] = [];
  for (const row of rows)
    row.forEach((cell, at) => {
      longest[at] = Math.max(longest[at] ?? 0, Math.ceil(lengthOf(cell, width)) + sides);
      least[at] = Math.max(least[at] ?? 0, Math.ceil(widestWord(cell, width)) + sides);
    });
  let sharedPx = Math.min(listPx, sumOf(longest));
  let sharing = sumOf(longest);
  return longest.map((length, at) => {
    const px = Math.max(least[at] ?? 0, (sharedPx * length) / sharing);
    sharedPx -= px;
    sharing -= length;
    return px - sides;
  });
}

const sumOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

/** How long `runs` are on one line. */
function lengthOf(runs: readonly Run[], width: TextWidth): number {
  return runs.reduce((sum, run) => sum + width(run.text, run.face) + 2 * (run.sidePx ?? 0), 0);
}
