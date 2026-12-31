// Where the person's own messages stand in an open conversation (Lervo ADE rooms, "The person's own
// message").
import type { ConversationItem } from "@lervo/session-host-contract";

import type { OutgoingReply } from "./outgoing-reply";
import { arrivedCopies, outgoingRows, standingRows } from "./outgoing-rows";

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

/** The replies the card sent, as the outbox holds them. */
export interface SentReplies {
  /** Those on their way, in the order they were sent. */
  readonly replies: readonly OutgoingReply[];
  /** The copies that stand in a sent reply's row, by item ID, to that row's key. */
  readonly rows: ReadonlyMap<string, string>;
  /** Whether the replies on their way show, at the end of the list. */
  readonly shows: boolean;
}

/** The timeline's rows with the person's messages where they stand. */
interface OrderedRows {
  readonly rows: readonly SaidItem[];
  /** The copies that came, by item ID, to the key of the reply each one is. */
  readonly found: ReadonlyMap<string, string>;
  /** The replies on their way that `rows` holds, by key; the others end the list. */
  readonly standing: ReadonlySet<string>;
}

const NO_COPIES: ReadonlyMap<string, string> = new Map();
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Keeps each message the person sent where its row stood as the session's copy came, for as long as
 * the conversation is open. The copy is stamped when the session took the message, and a line of a
 * later time may have reached the app first. Sorted by its time, the message went up over that line,
 * by 149 px in one frame, or waited where the reader read, and its row was given up meanwhile
 * (pli_c43b67e2, pli_960b73cd).
 *
 * What a session holds after its copy follows the message, so no answer stands over its question. A
 * conversation opened anew has no such place, and sorts by time alone.
 */
export class OwnPlaces {
  private sent: SentReplies = { replies: [], rows: NO_COPIES, shows: false };
  /** The place each message keeps, by its row's key. */
  private readonly places = new Map<string, Place>();
  /** The place of the last line the list held, or null before it held one. */
  private end: Place | null = null;

  /** Takes what the card sent, before the timeline is worked out with it. */
  takes(sent: SentReplies): void {
    this.sent = sent;
  }

  /**
   * Puts the person's messages of `rows` where they stand. `lines` is every session's line in time
   * order, the folded copies included, and `copies` names the copy shown for each folded one.
   */
  order(
    lines: readonly SaidItem[],
    rows: readonly SaidItem[],
    copies: ReadonlyMap<string, string>,
  ): OrderedRows {
    const { replies, shows } = this.sent;
    const keys = standingRows(this.sent.rows, copies);
    const found =
      replies.length === 0
        ? NO_COPIES
        : arrivedCopies(
            rows.map(({ item }) => item),
            replies,
            keys,
          );
    if (shows && this.end !== null) this.hold(this.end, rows, found);
    const standing = shows
      ? outgoingRows(replies, found).filter(({ itemId }) => this.places.has(itemId))
      : [];
    const moved = this.movedPlaces(lines, (itemId) => {
      const shown = copies.get(itemId) ?? itemId;
      return found.get(shown) ?? keys.get(shown);
    });
    for (const { itemId } of standing) moved.set(itemId, this.places.get(itemId) as Place);
    const placeOf = ({ item }: SaidItem) => moved.get(item.itemId) ?? timeOf(item);
    const ordered =
      moved.size === 0
        ? rows
        : putIn([...standing.map((item) => ({ item, agentId: null })), ...rows], moved, placeOf);
    const last = ordered.at(-1);
    this.end = last === undefined ? null : placeOf(last);
    return {
      rows: ordered,
      found,
      standing: standing.length === 0 ? NO_KEYS : new Set(standing.map(({ itemId }) => itemId)),
    };
  }

  /**
   * Gives each reply whose copy just came its place: by its time, but after `end`, where its row
   * stood. A reply sent before it, whose copy is still to come, stood over it and stays there.
   */
  private hold(end: Place, rows: readonly SaidItem[], found: ReadonlyMap<string, string>): void {
    if (found.size === 0) return;
    const copies = new Map(
      rows.flatMap(({ item }) => {
        const key = found.get(item.itemId);
        return key === undefined ? [] : [[key, next(timeOf(item))] as const];
      }),
    );
    const { replies } = this.sent;
    const last = replies.findLastIndex(({ key }) => copies.has(key));
    let after = end;
    for (const { key, landed } of replies.slice(0, last + 1)) {
      if (landed) continue;
      const held = this.places.get(key) ?? later(copies.get(key), next(after));
      this.places.set(key, held);
      after = later(held, after);
    }
  }

  /** The place of each line that does not stand by its time alone, by its item's ID. */
  private movedPlaces(
    lines: readonly SaidItem[],
    keyOf: (itemId: string) => string | undefined,
  ): Map<string, Place> {
    const moved = new Map<string, Place>();
    if (this.places.size === 0) return moved;
    /** The place of the last such message in each session, which what comes after it follows. */
    const lanes = new Map<string | null, Place>();
    for (const { item, agentId } of lines) {
      const key = keyOf(item.itemId);
      const held = key === undefined ? undefined : this.places.get(key);
      const over = lanes.get(agentId);
      if (held !== undefined) {
        lanes.set(agentId, later(over, held));
        moved.set(item.itemId, held);
      } else if (over !== undefined && compare(over, timeOf(item)) > 0)
        moved.set(item.itemId, over);
    }
    return moved;
  }
}

const timeOf = (item: ConversationItem): Place => ({ at: item.createdAtMs, step: 0 });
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
