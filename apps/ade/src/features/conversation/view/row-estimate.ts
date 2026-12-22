// The height a conversation row is counted as before it is measured (conversation-scroll.md). It
// reads a message line by line, without parsing its Markdown, because every row not yet measured
// is estimated at once. Its sizes are what `Conversation.module.css`, `renderers.module.css`, and
// `Markdown.module.css` draw at the conversation's full width. A line is a whole number of pixels
// tall, because the WebKit of macOS rounds a line's height down to one, whatever the style asks for.
import type { ConversationItem } from "@lervo/session-host-contract";

import { followedKind, showsNothing } from "../model/shown-items";

/** The room above a row (`--row-room`), by what the row is and what it follows. */
const ROOM_PX = { first: 14, message: 28, answer: 20, run: 4 };
/** A closed tool line. */
const TOOL_LINE_PX = 22;
/** A row of any other kind, such as a notice or a question, with the room above it. */
const OTHER_ROW_PX = 72;

/** The owner's bubble: the room inside it, one line, and how many narrow characters that holds. */
const BUBBLE = { roomPx: 20, linePx: 23, columns: 82 };
/** A reply's text: one line, the room between blocks, and between the items of a list. */
const REPLY = { linePx: 24, blockGapPx: 12, itemGapPx: 4, columns: 110 };
/** A code block, whose long lines scroll instead of wrapping. */
const CODE = { roomPx: 24, linePx: 22 };
/** A table's row: what it keeps around its text, and a line of that text. */
const TABLE = { rowRoomPx: 13, linePx: 17, columns: 124 };

/** The first wide character, as Korean, Japanese, and Chinese are, and how many columns one takes. */
const FIRST_WIDE = 0x2e80;
const WIDE_COLUMNS = 1.9;

const FENCE = /^\s*(?:`{3,}|~{3,})/u;
const LIST_ITEM = /^\s*(?:[-+*]|\d{1,9}[.)])\s/u;
const TABLE_ROW = /^\s*\|/u;
const TABLE_DELIMITER = /^\s*\|[\s|:-]+$/u;
/** What draws nothing itself: the marks that style the text around them, and where a link goes. */
const UNDRAWN = /\*\*|`|\]\([^)\s]*\)/gu;

/**
 * The height the row of `items[index]` is counted as. The virtual list moves the scroll by what
 * each estimate missed when a row above the reader mounts, and in WebKit it holds that move while
 * the wheel turns, so a closer estimate leaves less to move. A row that shows nothing is 0 px tall.
 */
export function estimatedRowHeight(
  items: readonly ConversationItem[],
  index: number,
  over: ReadonlySet<string>,
): number {
  const item = items[index];
  if (item === undefined || showsNothing(item, over)) return 0;
  const room = roomAbove(item.kind, followedKind(items, index, over));
  if (item.kind === "tool_activity") return room + TOOL_LINE_PX;
  if (item.kind === "user_message") return room + bubbleHeight(item.text);
  if (item.kind === "agent_message") return room + replyHeight(item.text);
  return OTHER_ROW_PX;
}

type Kind = ConversationItem["kind"];

function roomAbove(kind: Kind, follows: Kind | undefined): number {
  if (follows === undefined) return ROOM_PX.first;
  if (kind === "tool_activity" && follows === "tool_activity") return ROOM_PX.run;
  return kind === "user_message" && follows !== "tool_activity" ? ROOM_PX.message : ROOM_PX.answer;
}

/** The owner's words, which keep every line break they were written with. */
function bubbleHeight(text: string): number {
  const lines = text.split("\n").reduce((sum, line) => sum + linesOf(line, BUBBLE.columns), 0);
  return BUBBLE.roomPx + lines * BUBBLE.linePx;
}

/** What the line before belongs to: a blank line and a closed fence end their block. */
type Block = "none" | "text" | "list" | "table" | "code";

/** A reply's blocks: paragraphs, lists, tables, and code, each by its own lines and room. */
function replyHeight(text: string): number {
  let height = 0;
  let block = "none" as Block;
  let drawn = false;
  const enter = (next: Block): boolean => {
    if (block === next) return false;
    if (drawn) height += REPLY.blockGapPx;
    drawn = true;
    block = next;
    return true;
  };
  for (const line of text.split("\n")) {
    if (FENCE.test(line)) {
      if (block === "code") block = "none";
      else if (enter("code")) height += CODE.roomPx;
    } else if (block === "code") height += CODE.linePx;
    else if (line.trim() === "") block = "none";
    else if (TABLE_ROW.test(line)) {
      enter("table");
      if (!TABLE_DELIMITER.test(line))
        height += TABLE.rowRoomPx + linesOf(line, TABLE.columns) * TABLE.linePx;
    } else {
      if (LIST_ITEM.test(line)) {
        if (!enter("list")) height += REPLY.itemGapPx;
      } else if (block !== "list") enter("text");
      height += linesOf(line.replace(UNDRAWN, ""), REPLY.columns) * REPLY.linePx;
    }
  }
  return drawn ? height : REPLY.linePx;
}

/** How many lines `text` wraps to at `width` narrow characters, and at least one. */
function linesOf(text: string, width: number): number {
  let columns = 0;
  for (const character of text)
    columns += (character.codePointAt(0) ?? 0) < FIRST_WIDE ? 1 : WIDE_COLUMNS;
  return Math.max(1, Math.ceil(columns / width));
}
