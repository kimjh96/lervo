// Where lines stand in an open conversation once they show (Lervo ADE rooms, "A line that comes late"
// and "The person's own message").
import type { ConversationItem } from "@lervo/session-host-contract";

import type { OutgoingReply } from "./outgoing-reply";
import { arrivedCopies, outgoingRows, standingRows } from "./outgoing-rows";
import { rowOf } from "./row-names";

/** A line of the timeline: an item, and the agent whose session holds it. */
export interface SaidItem {
  readonly item: ConversationItem;
  readonly agentId: string | null;
}

/** A place in the timeline: a time, and how many messages stand there after the lines of that time. */
interface Place {
  readonly at: number;
  readonly step: number;
}

/** What the timeline is worked out with beside the sessions' items. */
export interface Coming {
  /** Those on their way, in the order they were sent. */
  readonly replies: readonly OutgoingReply[];
  /** The copies that stand in a sent reply's row, by the row's name, to that row's key. */
  readonly rows: ReadonlyMap<string, string>;
  /** Whether the conversation shows its rows, so not while it still opens. */
  readonly shows: boolean;
  /** Whether an item came live while the conversation was open; a page brought any other. */
  readonly cameLive: (itemId: string) => boolean;
}

/** The timeline's rows where they stand. */
interface OrderedRows {
  readonly rows: readonly SaidItem[];
  /** The items that stand in a sent reply's row, by item ID, to that row's key. */
  readonly sentRows: ReadonlyMap<string, string>;
  /** Those whose copy just came, by row name, to the key of the reply each one is. */
  readonly landed: ReadonlyMap<string, string>;
  /** The replies on their way that `rows` holds, by key; the others end the list. */
  readonly standing: ReadonlySet<string>;
}

const NO_COPIES: ReadonlyMap<string, string> = new Map();
const NO_KEYS: ReadonlySet<string> = new Set();
/** The end of a list that showed replies on their way and no line yet. */
const BEFORE_ALL: Place = { at: -Infinity, step: 0 };
/** How many lines keep a place that is not their time's, the newest of them. */
const KEPT = 500;

/**
 * Keeps the place of each line an open conversation shows, so nothing goes in between lines already
 * shown. A line can reach the app after lines of a later time, as a reply whose first words come
 * after another agent's tool line. It stands under the last line then, as any new one does. Sorted by
 * its time it went in between, and moved the lines over it by 78 to 149 px (pli_4f71e25a).
 *
 * A message the person sent keeps the place where its row stood as the session's copy came, though
 * the copy is stamped earlier (pli_c43b67e2, pli_960b73cd). What a page brings is history, and goes
 * in by its time, but after a kept line its session said before it. A conversation opened anew has
 * no kept place, and sorts by time alone.
 */
export class KeptPlaces {
  private coming: Coming = {
    replies: [],
    rows: NO_COPIES,
    shows: false,
    cameLive: () => false,
  };
  /** The place each message the person sent keeps, by the key of its row. */
  private readonly sent = new Map<string, Place>();
  /** The place of each other line that does not stand by its time, by its row's name. */
  private readonly kept = new Map<string, Place>();
  /** The replies whose own row the list last showed, by key. */
  private stood: ReadonlySet<string> = NO_KEYS;
  /** The rows the list last held, by name. */
  private listed: ReadonlySet<string> = NO_KEYS;
  /** The place of the last line the list held, or null before it held one. */
  private end: Place | null = null;

  /** Takes what comes beside the sessions' items, before the timeline is worked out with it. */
  takes(coming: Coming): void {
    this.coming = coming;
  }

  /**
   * Puts `rows` where they stand. `lines` is every session's line in time order, the folded copies
   * included, and `copies` names the copy shown for each folded one. The replies on their way show
   * where the list `reaches` the live end, which it does once every session is read to its end.
   */
  order(
    lines: readonly SaidItem[],
    rows: readonly SaidItem[],
    copies: ReadonlyMap<string, string>,
    reaches: boolean,
  ): OrderedRows {
    const { replies } = this.coming;
    const shows = this.coming.shows && reaches;
    const keys = standingRows(
      lines.map(({ item }) => item),
      this.coming.rows,
      copies,
    );
    const found =
      replies.length === 0
        ? NO_COPIES
        : arrivedCopies(
            rows.map(({ item }) => item),
            replies,
            keys,
          );
    // A line that comes in the same commit goes in over the message, which stands at the very end.
    const end = this.end ?? (this.stood.size > 0 ? BEFORE_ALL : null);
    this.hold(shows && end !== null ? next(end) : undefined, rows, found);
    const pending = shows ? outgoingRows(replies, found) : [];
    this.stood = pending.length === 0 ? NO_KEYS : new Set(pending.map(({ itemId }) => itemId));
    const standing = pending.filter(({ itemId }) => this.sent.has(itemId));
    const sentPlace = (itemId: string) => {
      const shown = copies.get(itemId) ?? itemId;
      const key = found.get(shown) ?? keys.get(shown);
      return key === undefined ? undefined : this.sent.get(key);
    };
    this.keep(lines, rows, sentPlace, shows);
    const moved = new Map<string, Place>();
    if (this.sent.size + this.kept.size > 0)
      for (const { item } of rows) {
        const place = sentPlace(item.itemId) ?? this.kept.get(rowOf(item));
        if (place !== undefined) moved.set(item.itemId, place);
      }
    for (const { itemId } of standing) moved.set(itemId, this.sent.get(itemId) as Place);
    const placeOf = ({ item }: SaidItem) => moved.get(item.itemId) ?? timeOf(item);
    const ordered =
      moved.size === 0
        ? rows
        : putIn([...standing.map((item) => ({ item, agentId: null })), ...rows], moved, placeOf);
    const last = ordered.at(-1);
    this.end = last === undefined ? null : placeOf(last);
    this.listed = new Set(ordered.map(({ item }) => rowOf(item)));
    return {
      rows: ordered,
      sentRows: found.size === 0 ? keys : new Map([...keys, ...found]),
      landed: found.size === 0 ? NO_COPIES : byRow(rows, found),
      standing: standing.length === 0 ? NO_KEYS : new Set(standing.map(({ itemId }) => itemId)),
    };
  }

  /**
   * Gives each reply whose copy just came its place: by its time, but after `end`, where its row
   * stood. A reply sent before it, whose copy is still to come, stood over it and stays there. Where
   * the list shows history, and so no reply on its way, there is no `end`: the copy keeps its time.
   * So does one that a page brings while no row stood for it: the reply was history until that page
   * (`passedReplies`), and is again.
   */
  private hold(
    end: Place | undefined,
    rows: readonly SaidItem[],
    found: ReadonlyMap<string, string>,
  ): void {
    if (found.size === 0) return;
    const { replies, cameLive } = this.coming;
    const stamped = new Map<string, Place>();
    for (const { item } of rows) {
      const key = found.get(item.itemId);
      if (key === undefined) continue;
      const place = next(timeOf(item));
      const history = end === undefined || !(this.stood.has(key) || cameLive(item.itemId));
      if (history) this.sent.set(key, this.sent.get(key) ?? place);
      else stamped.set(key, place);
    }
    if (end === undefined || stamped.size === 0) return;
    const last = replies.findLastIndex(({ key }) => stamped.has(key));
    let after = end;
    for (const { key, landed } of replies.slice(0, last + 1)) {
      if (landed) continue;
      const held = this.sent.get(key) ?? later(stamped.get(key), next(after));
      this.sent.set(key, held);
      after = later(held, after);
    }
  }

  /**
   * Keeps a place for each line the list did not hold yet that may not stand by its time: one that
   * came live stands after the last line, and any after a kept line its session said before it. A
   * line the list held stays where it is.
   */
  private keep(
    lines: readonly SaidItem[],
    rows: readonly SaidItem[],
    sentPlace: (itemId: string) => Place | undefined,
    shows: boolean,
  ): void {
    const { end, coming } = this;
    if (end === null) return;
    const shown = new Set(rows.map(({ item }) => item.itemId));
    /** The place of the last kept line of each session, which what comes after it follows. */
    const lanes = new Map<string | null, Place>();
    for (const { item, agentId } of lines) {
      const row = rowOf(item);
      const over = lanes.get(agentId);
      let place = sentPlace(item.itemId) ?? this.kept.get(row);
      if (place === undefined && shown.has(item.itemId) && !this.listed.has(row)) {
        const least = shows && coming.cameLive(item.itemId) ? later(over, next(end)) : over;
        if (least !== undefined && compare(least, timeOf(item)) > 0) {
          place = least;
          this.kept.set(row, place);
        }
      }
      if (place !== undefined) lanes.set(agentId, later(over, place));
    }
    for (const row of this.kept.keys()) {
      if (this.kept.size <= KEPT) break;
      this.kept.delete(row);
    }
  }
}

/** `found` by the name of each copy's row, which stays its own when its session's index moves. */
const byRow = (
  rows: readonly SaidItem[],
  found: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> =>
  new Map(
    rows.flatMap(({ item }) => {
      const key = found.get(item.itemId);
      return key === undefined ? [] : [[rowOf(item), key] as const];
    }),
  );

const timeOf = (item: ConversationItem): Place => ({
  at: item.createdAtMs,
  step: 0,
});
const next = ({ at, step }: Place): Place => ({ at, step: step + 1 });
/** Below 0 when `one` is before `other`, 0 at the same place, above 0 after it. */
const compare = (one: Place, other: Place): number => one.at - other.at || one.step - other.step;
const later = (one: Place | undefined, other: Place): Place =>
  one !== undefined && compare(one, other) > 0 ? one : other;

/**
 * `rows` with each that `moved` names after the last of the others at its place or before it. The
 * others keep their order.
 */
function putIn(
  rows: readonly SaidItem[],
  moved: ReadonlyMap<string, Place>,
  placeOf: (row: SaidItem) => Place,
): readonly SaidItem[] {
  const others = rows.filter(({ item }) => !moved.has(item.itemId));
  const slots = new Map<number, SaidItem[]>();
  const goIn = rows
    .filter(({ item }) => moved.has(item.itemId))
    .toSorted((one, other) => compare(placeOf(one), placeOf(other)));
  for (const row of goIn) {
    const slot = others.findLastIndex((other) => compare(placeOf(other), placeOf(row)) <= 0) + 1;
    slots.set(slot, [...(slots.get(slot) ?? []), row]);
  }
  return [
    ...(slots.get(0) ?? []),
    ...others.flatMap((row, at) => [row, ...(slots.get(at + 1) ?? [])]),
  ];
}
