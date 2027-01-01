// The words after an answer a hook held, which one quiet line under the answer holds (ADR-0985).
import { ANSWER_HELD, TURN_ENDED, type ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";
import { spokenByAgent } from "./room";
import { isOneLine } from "./row-begins";
import { rowOf, type WindowItem } from "./row-names";

/** Which agent messages fold, and the line each folds behind. */
export interface HeldWords {
  /** How many messages each line holds, by the item of its first, in whose row it stands. */
  readonly lines: ReadonlyMap<string, number>;
  /** The line of each folded message, by item. */
  readonly lineOf: ReadonlyMap<string, string>;
  /** The name of the row each line stands in, which it keeps as the session's index moves. */
  readonly rows: ReadonlyMap<string, string>;
}

/** The line one message folds behind, and how many messages that line holds. */
export interface HeldWord {
  readonly line: string;
  /** The name of the row the line stands in. */
  readonly row: string;
  readonly count: number;
}

/** The line `itemId` folds behind; undefined when the message shows. */
export function heldWordOf(held: HeldWords, itemId: string): HeldWord | undefined {
  const line = held.lineOf.get(itemId);
  if (line === undefined) return undefined;
  return { line, row: held.rows.get(line) ?? line, count: held.lines.get(line) ?? 1 };
}

/** No words fold. */
export const NONE_HELD: HeldWords = { lines: new Map(), lineOf: new Map(), rows: new Map() };

const notes = (item: ConversationItem, code: string): boolean =>
  item.kind === "lervo_notice" && item.code === code;

/**
 * The lines each session writes between the mark of its held answer and its turn's end, so the answer
 * stays the turn's last message. They fold and are never dropped. A message of several lines is no
 * closing line but a report newer than the answer, so it shows, and what follows it starts a new
 * line; one that says the held answer again word for word folds, or the answer would show twice.
 * What else the agent does there, such as its tool lines and questions, shows as ever.
 *
 * The owner writing, or a message delivered to the session, ends the fold, since what follows
 * answers them. Another speaker between the words starts a new line, so a folded message always
 * follows its own speaker and leaves no name over nothing. `plain` names the rows of the messages the
 * reader already saw unfolded, which stay so when an earlier page brings the mark.
 */
export function heldWords(items: readonly WindowItem[], plain: ReadonlySet<string>): HeldWords {
  const lines = new Map<string, number>();
  const lineOf = new Map<string, string>();
  const rows = new Map<string, string>();
  // The sessions whose answer is held, each with the line its next words join, if any yet.
  const held = new Map<string, string | undefined>();
  // What each session said last, and the answers of its turn a hook held.
  const last = new Map<string, string>();
  const answers = new Map<string, Set<string>>();
  let speaker: string | undefined;
  for (const item of items) {
    const lane = laneOf(item.itemId);
    if (item.kind === "user_message") held.clear();
    if (item.kind === "peer_message" || notes(item, TURN_ENDED)) held.delete(lane);
    if (notes(item, ANSWER_HELD)) {
      if (!held.has(lane)) {
        held.set(lane, undefined);
        answers.set(lane, new Set());
      }
      const answer = last.get(lane);
      if (answer !== undefined) answers.get(lane)?.add(answer);
    }
    if (item.kind === "lervo_notice") continue;
    const speaks = spokenByAgent(item) ? lane : undefined;
    if (held.has(lane) && speaks !== speaker) held.set(lane, undefined);
    speaker = speaks;
    if (item.kind !== "agent_message") continue;
    const text = item.text.trim();
    last.set(lane, text);
    if (!held.has(lane)) continue;
    const folds = isOneLine(text) || answers.get(lane)?.has(text) === true;
    if (!folds || plain.has(rowOf(item))) {
      held.set(lane, undefined);
      continue;
    }
    const line = held.get(lane) ?? item.itemId;
    if (line === item.itemId) rows.set(line, rowOf(item));
    held.set(lane, line);
    lines.set(line, (lines.get(line) ?? 0) + 1);
    lineOf.set(item.itemId, line);
  }
  return lines.size === 0 ? NONE_HELD : { lines, lineOf, rows };
}

/** The rows of the agent messages of `items` that `held` does not fold. */
export function shownPlain(items: readonly WindowItem[], held: HeldWords): ReadonlySet<string> {
  return new Set(
    items
      .filter((item) => item.kind === "agent_message" && !held.lineOf.has(item.itemId))
      .map(rowOf),
  );
}

/**
 * `over` with the folded messages whose line stands in another's row, so their rows take no room.
 * The row that holds a line shows it even when a later message repeats its own (`repeatedMessages`).
 */
export function withFolded(over: ReadonlySet<string>, held: HeldWords): ReadonlySet<string> {
  if (held.lineOf.size === 0) return over;
  const silent = new Set([...over, ...held.lineOf.keys()]);
  for (const line of held.lines.keys()) silent.delete(line);
  return silent;
}
