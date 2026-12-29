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

/**
 * What the row of `items[index]` takes from what lies around it: its marks, and whether it names its
 * speaker (`changes`, `roomView`). The same item is as tall as before only while this is the same.
 */
export function rowRoom(
  items: readonly ConversationItem[],
  index: number,
  over: ReadonlySet<string>,
  changes: ReadonlySet<string>,
): string {
  const speaks = changes.has(items[index]?.itemId ?? "");
  return JSON.stringify([rowMarks(items, index, over), speaks]);
}

/** What each row of a window takes from what lies around it, worked out once while that stays. */
export interface RowRooms {
  /** The marks of the row of `items[at]`: the same object, so an unchanged row is not drawn again. */
  readonly marks: (at: number) => RowMarks | undefined;
  /** What that row shows, at the view's width: its height holds only for this. */
  readonly shows: (at: number) => string;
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
  return {
    marks: eachOnce((at) => rowMarks(items, at, over)),
    shows: eachOnce((at) => `${width} ${rowRoom(items, at, over, changes)}`),
  };
}

function eachOnce<Value>(of: (at: number) => Value): (at: number) => Value {
  const known = new Map<number, Value>();
  return (at) => {
    if (!known.has(at)) known.set(at, of(at));
    return known.get(at) as Value;
  };
}
