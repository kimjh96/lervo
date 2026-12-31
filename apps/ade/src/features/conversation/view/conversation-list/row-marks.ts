// What a conversation row tells its styles about itself, so its room follows what it shows and what
// it follows (ADE design patterns, "A run of tool lines"). The app's rows and the layout harness's
// room take their marks from here, so the harness measures the rows the app lays out.
import type { ConversationItem } from "@lervo/session-host-contract";

import { goesWhenOver } from "../../model/notices-over";
import { followedKind, showsNothing } from "../../model/shown-items";

/** The data attributes `ConversationRow.module.css` spaces a row by. */
export interface RowMarks {
  readonly "data-kind": ConversationItem["kind"];
  readonly "data-silent": "true" | undefined;
  readonly "data-ends": "true" | undefined;
  readonly "data-follows": ConversationItem["kind"] | undefined;
}

/** The marks of the row of `items[index]`, or none past the end. */
export function rowMarks(
  items: readonly ConversationItem[],
  index: number,
  over: ReadonlySet<string>,
): RowMarks | undefined {
  const item = items[index];
  if (item === undefined) return undefined;
  return {
    "data-kind": item.kind,
    "data-silent": showsNothing(item, over) ? "true" : undefined,
    "data-ends": goesWhenOver(item) ? "true" : undefined,
    "data-follows": followedKind(items, index, over),
  };
}

/** Each kind's place in a row's room, from 1: 0 is a row with nothing shown before it. */
const KIND_PLACE: Readonly<Record<ConversationItem["kind"], number>> = {
  user_message: 1,
  agent_message: 2,
  tool_activity: 3,
  lervo_notice: 4,
  peer_message: 5,
  question: 6,
};
/** More than any place above. */
const KIND_PLACES = 8;
/** More than any room of a row (`roomOf`): two kinds, and three marks that are there or not. */
const ROOMS = KIND_PLACES * KIND_PLACES * 2 * 2 * 2;

/**
 * A row's marks and whether it names its speaker, as one number: a list of hundreds of rows works
 * all of them out again for each item that arrives, and numbers leave nothing behind to collect.
 */
function roomOf(marks: RowMarks | undefined, speaks: boolean): number {
  if (marks === undefined) return 0;
  const follows = marks["data-follows"];
  const kinds =
    KIND_PLACE[marks["data-kind"]] * KIND_PLACES +
    (follows === undefined ? 0 : KIND_PLACE[follows]);
  const silent = marks["data-silent"] === "true" ? 1 : 0;
  const ends = marks["data-ends"] === "true" ? 1 : 0;
  return ((kinds * 2 + silent) * 2 + ends) * 2 + (speaks ? 1 : 0);
}

/**
 * Whether what a row shows changed only in what stands over its words: its speaker line, or the room
 * it keeps under the row before it. `was` and `now` are what it showed (`RowRooms.shows`).
 */
export function changedOverWords(was: number, now: number): boolean {
  return was !== now && withoutTop(was) === withoutTop(now);
}

/** What a row shows without the kind it follows and its speaker line, as `roomOf` counts them. */
function withoutTop(shows: number): number {
  const follows = Math.floor(shows / KIND_PLACES) % KIND_PLACES;
  return shows - follows * KIND_PLACES - (shows % 2);
}

/**
 * What the row of `items[index]` takes from what lies around it: its marks, and whether it names its
 * speaker (`changes`, `roomView`). The same item is as tall as before only while this is the same.
 */
export function rowRoom(
  items: readonly ConversationItem[],
  index: number,
  over: ReadonlySet<string>,
  changes: ReadonlySet<string>,
): number {
  return roomOf(rowMarks(items, index, over), changes.has(items[index]?.itemId ?? ""));
}

/** What each row of a window takes from what lies around it, worked out once while that stays. */
export interface RowRooms {
  /** The marks of the row of `items[at]`: the same object, so an unchanged row is not drawn again. */
  readonly marks: (at: number) => RowMarks | undefined;
  /** What that row shows, at the view's width: its height holds only for this. */
  readonly shows: (at: number) => number;
}

/**
 * The rows' rooms, each worked out when first asked for. The list asks for every row above the view
 * at each step of a scroll, and only a change of what is given here changes an answer.
 */
export function rowRooms(
  items: readonly ConversationItem[],
  over: ReadonlySet<string>,
  changes: ReadonlySet<string>,
  width: number,
): RowRooms {
  const marks = eachOnce(items.length, (at) => rowMarks(items, at, over));
  return {
    marks,
    shows: eachOnce(
      items.length,
      (at) => width * ROOMS + roomOf(marks(at), changes.has(items[at]?.itemId ?? "")),
    ),
  };
}

function eachOnce<Value>(count: number, of: (at: number) => Value): (at: number) => Value {
  const known = new Array<Value | undefined>(count).fill(undefined);
  return (at) => (known[at] ??= of(at));
}
