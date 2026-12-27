import type { ConversationItem } from "@lervo/session-host-contract";

import type { HeldWords } from "../../model/held-words";
import { showsNothing } from "../../model/shown-items";

// Heights fitted to the rows a long conversation drew at the conversation's full width (324 tool
// lines, 90 replies; pli_50a93aec): the estimate misses a reply by 4 px on average.
/** A closed tool line: its text and the room above it. */
const TOOL_LINE_PX = 26;
/** The closed line of the words after a held answer: its text and the room above it. */
const HELD_LINE_PX = 42;
/** What a message keeps around its text. */
const MESSAGE_ROOM_PX = 26;
/** A line of a message, with its share of the room between paragraphs. */
const MESSAGE_LINE_PX = 29;
/** How many narrow characters a message's line holds. */
const LINE_COLUMNS = 108;
/** The first character drawn two columns wide, as Korean, Japanese, and Chinese are. */
const FIRST_WIDE = 0x2e80;
/** A row of any other kind, such as a notice or a question. */
const OTHER_ROW_PX = 72;

/**
 * The height a row is counted as before it is measured. The virtual list moves the scroll by what
 * each estimate missed when a row above the reader mounts, and WebKit shows such a move a frame
 * late when a new swipe starts on it, so a closer estimate leaves less to move
 * (conversation-scroll.md). A row that shows nothing is 0 px tall.
 */
export function estimatedRowHeight(
  item: ConversationItem,
  over: ReadonlySet<string>,
  held: HeldWords,
): number {
  if (showsNothing(item, over)) return 0;
  if (held.lines.has(item.itemId)) return HELD_LINE_PX;
  if (item.kind === "tool_activity") return TOOL_LINE_PX;
  if (item.kind === "agent_message" || item.kind === "user_message")
    return MESSAGE_ROOM_PX + MESSAGE_LINE_PX * linesOf(item.text);
  return OTHER_ROW_PX;
}

/** How many lines `text` takes, a blank line none, and at least one. */
function linesOf(text: string): number {
  let lines = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let columns = 0;
    for (const character of line) columns += (character.codePointAt(0) ?? 0) < FIRST_WIDE ? 1 : 2;
    lines += Math.ceil(columns / LINE_COLUMNS);
  }
  return Math.max(1, lines);
}
