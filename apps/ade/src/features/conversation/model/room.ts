// One conversation from its agents' sessions (Lervo ADE rooms, "The ADE").
import type { ConversationItem } from "@lervo/session-host-contract";

import { DrawnLines } from "./drawn-lines";
import { KeptPlaces, type SaidItem } from "./kept-places";
import { hasRow, withRows } from "./row-begins";
import { rowOf, type WindowItem } from "./row-names";
import { placesIn, type SessionRead, timelineSpan } from "./timeline-span";
import { WaitingLines } from "./waiting-lines";
import type { ConversationWindow } from "./window";

/** An agent that joined the conversation, and what its own session holds. */
export interface MemberLane {
  readonly agentId: string;
  readonly sessionId: string;
  readonly window: ConversationWindow;
}

/** What the timeline takes of a joined agent's lane: whose session it is, and its items. */
export interface MemberRows extends Pick<MemberLane, "agentId" | "sessionId"> {
  readonly window: SessionRead["window"];
}

/** A joined agent's items as the timeline names them, by the item its session holds. */
export type LaneItems = WeakMap<ConversationItem, ConversationItem>;

/**
 * A joined agent's item under the names the timeline gives it and its row, which carry its session:
 * each session counts its own items and its own index's moves. It stays the same object while the
 * session's item does, so its row is not drawn again for what arrives.
 */
function laneItem(named: LaneItems, sessionId: string, item: WindowItem): ConversationItem {
  const itemId = `${sessionId}:${item.itemId}`;
  const known = named.get(item);
  if (known?.itemId === itemId) return known;
  const row = item.rowId === undefined ? {} : { rowId: `${sessionId}:${item.rowId}` };
  const made: WindowItem = { ...item, itemId, ...row };
  named.set(item, made);
  return made;
}

/** The conversation as one timeline, and the agent that said or did each item. */
export interface RoomView {
  readonly window: ConversationWindow;
  /** The agent of each item an agent produced, by item ID. */
  readonly speakers: ReadonlyMap<string, string>;
  /** Items before which the speaking agent changed, so a speaker line precedes them. */
  readonly changes: ReadonlySet<string>;
  /**
   * Every session's items in time order from the first the timeline shows, or from a question asked
   * before that, the owner's copies the timeline folds included, so what each session followed its
   * question with stays known (Orin, pli_18e385d1).
   */
  readonly lanes: readonly ConversationItem[];
  /** Those whose line came with an item before them, to that item: it moves as that item's row does. */
  readonly cameWith: ReadonlyMap<string, string>;
  /** Lines that waited and have just gone in at the live end, where they arrive (`WaitingLines`). */
  readonly entered: ReadonlySet<string>;
  /** Each folded copy of the owner's turn, by its item ID, to the copy the timeline shows. */
  readonly copies: ReadonlyMap<string, string>;
  /** The items that stand in a sent reply's row, by item ID, to that row's key. */
  readonly sentRows: ReadonlyMap<string, string>;
  /** The copies that just came of the replies on their way, by row name, to each reply's key. */
  readonly landed: ReadonlyMap<string, string>;
  /** The replies on their way that the window holds over later lines, by key (`KeptPlaces`). */
  readonly standing: ReadonlySet<string>;
}

/**
 * How far apart two copies of the owner's turn may arrive in different agents' sessions. The
 * agents a turn mentions join one after another, each within the core link's command deadline of
 * 120 s, so the copies of one turn spread over tens of seconds (46 s for five agents).
 */
const SAME_TURN_MS = 120_000;

/** Whether an item is what a session's own agent said or did. */
export function spokenByAgent(item: ConversationItem): boolean {
  return item.kind === "agent_message" || item.kind === "tool_activity" || item.kind === "question";
}

type PeerMessage = Extract<ConversationItem, { kind: "peer_message" }>;

/**
 * The team agent that sent a peer message, or undefined when nothing the core recorded says. A
 * name alone is no sender: a session names itself, so a session named "Mira" is not Mira (Orin,
 * pli_4f00f0d4). The core names it from its own delivery record (`fromAgentId`, pli_79b5ffe8).
 */
export type SenderOf = (item: PeerMessage) => string | undefined;

/** The agent the core's delivery record names as a peer message's sender. */
export const recordedSender: SenderOf = (item) => item.fromAgentId;

/**
 * Interleaves the lead's window with the sessions of the agents that joined, by time. A delivered
 * turn repeats a message the timeline already shows, so a peer message leaves a room's timeline,
 * unless it crossed from another conversation (its `origin`), which nothing here repeats
 * (ADR-0670). The owner's turn sent to several agents shows once, however late the last one
 * joined. The timeline shows the time every session is read for (`timelineSpan`): before and after it,
 * one of them has items that are not read, so the window says more exists there instead of leaving
 * them out in silence. A reply without words has no row in it, and names no speaker, until
 * it has one (`hasRow`).
 * A line that would push those being read waits, and shows in no row until it goes in (`waiting`).
 * A message the person sent stays where its row stood (`places`). Whoever works the timeline out
 * again as items arrive gives the same `named`, `drawn`, `waiting`, and `places` each time.
 */
export function roomView(
  lead: ConversationWindow,
  leadAgentId: string | null,
  members: readonly MemberRows[],
  senderOf: SenderOf = recordedSender,
  named: LaneItems = new WeakMap(),
  drawn: DrawnLines = new DrawnLines(),
  waiting: WaitingLines = new WaitingLines(),
  places: KeptPlaces = new KeptPlaces(),
): RoomView {
  if (members.length === 0) {
    const items = withRows(lead.items);
    const said = items.map((item) => ({ item, agentId: leadAgentId }));
    const copies = new Map<string, string>();
    const ordered = places.order(said, said, copies, !lead.hasLater);
    const { shown, ...lines } = linesOf(
      ordered,
      (rows) => speakersOf(rows, leadAgentId, senderOf, false),
      drawn,
      waiting,
    );
    const whole = shown === ordered.rows && shown === said && items === lead.items;
    return {
      window: whole ? lead : { ...lead, items: shown.map(({ item }) => item) },
      ...lines,
      lanes: lead.items,
      copies,
    };
  }
  const sessions = [{ window: lead }, ...members];
  const span = timelineSpan(sessions);
  const tagged: {
    item: ConversationItem;
    agentId: string | null;
    order: number;
    row: boolean;
    /** Whether the item was said in the time the timeline shows. */
    within: boolean;
  }[] = [];
  const leadShown = placesIn(lead.items, span);
  const leadFrom = heldFrom(lead.items, leadShown);
  lead.items.slice(leadFrom).forEach((item, at) => {
    const order = leadFrom + at;
    tagged.push({
      item,
      agentId: leadAgentId,
      order,
      row: hasRow(lead.items, order),
      within: order >= leadShown[0] && order < leadShown[1],
    });
  });
  // Whether another agent spoke before these rows, or may have, since its own beginning is unread.
  let earlier = false;
  for (const member of members) {
    const other = member.agentId !== leadAgentId;
    if (other && member.window.hasEarlier) earlier = true;
    const { items } = member.window;
    const places = placesIn(items, span);
    if (other && !earlier)
      earlier = items
        .slice(0, places[0])
        .some((item, at) => spokenByAgent(item) && hasRow(items, at));
    const from = heldFrom(items, places);
    items.slice(from).forEach((item, at) => {
      const order = from + at;
      tagged.push({
        item: laneItem(named, member.sessionId, item),
        agentId: member.agentId,
        order: lead.items.length + order,
        row: hasRow(items, order),
        within: order >= places[0] && order < places[1],
      });
    });
  }
  // Each owner's turn shown so far: its text, the sessions that hold a copy, the latest copy, and
  // the copy shown.
  const owner: { text: string; lanes: Set<string | null>; at: number; shown: string }[] = [];
  const copies = new Map<string, string>();
  const sorted = tagged
    .toSorted((a, b) => a.item.createdAtMs - b.item.createdAtMs || a.order - b.order)
    // A message that crossed from another conversation shows; a peer message within the room
    // repeats what the timeline shows.
    .filter(({ item }) => item.kind !== "peer_message" || item.origin !== undefined);
  const kept = sorted.filter(({ item, agentId, row, within }) => {
    if (!row || !within) return false;
    if (item.kind !== "user_message") return true;
    // Another session's copy of a turn already shown; a session's own repeat is a new turn.
    const turn = owner.find(
      (seen) =>
        seen.text === item.text &&
        !seen.lanes.has(agentId) &&
        item.createdAtMs - seen.at < SAME_TURN_MS,
    );
    if (turn !== undefined) {
      turn.lanes.add(agentId);
      turn.at = item.createdAtMs;
      copies.set(item.itemId, turn.shown);
      return false;
    }
    owner.push({
      text: item.text,
      lanes: new Set([agentId]),
      at: item.createdAtMs,
      shown: item.itemId,
    });
    return true;
  });
  const hasLater = sessions.some(({ window }) => window.hasLater);
  const { shown, speakers, ...lines } = linesOf(
    places.order(sorted, kept, copies, !hasLater),
    (rows) => speakersOf(rows, leadAgentId, senderOf, earlier),
    drawn,
    waiting,
  );
  // The card can show a question asked before or after the time the timeline shows.
  for (const { item, agentId, within } of sorted)
    if (!within && agentId !== null && spokenByAgent(item)) speakers.set(item.itemId, agentId);
  return {
    window: {
      ...lead,
      items: shown.map(({ item }) => item),
      hasEarlier: sessions.some(({ window }) => window.hasEarlier),
      hasLater,
    },
    speakers,
    ...lines,
    lanes: sorted.map(({ item }) => item),
    copies,
  };
}

/**
 * The place from which the timeline takes a session's items: the first it shows, or a question asked
 * before that, which the card can show and which what follows it answers. The others cost nothing.
 */
function heldFrom(items: readonly ConversationItem[], [start]: readonly [number, number]): number {
  const question = items.findIndex(({ kind }) => kind === "question");
  return question === -1 ? start : Math.min(question, start);
}

/**
 * What the list shows of `rows`: those that do not wait, and the speaker lines among them. Who said
 * a line is known while it waits, since the card can show its question.
 */
function linesOf(
  { rows, sentRows, landed, standing }: ReturnType<KeptPlaces["order"]>,
  speakersIn: (rows: readonly SaidItem[]) => ReturnType<typeof speakersOf>,
  drawn: DrawnLines,
  waiting: WaitingLines,
): Pick<RoomView, "changes" | "cameWith" | "entered" | "sentRows" | "landed" | "standing"> & {
  speakers: Map<string, string>;
  shown: readonly SaidItem[];
} {
  const nameOf = ({ item }: SaidItem) => rowOf(item);
  const { speakers, changes } = speakersIn(rows);
  const said = new Set(
    rows.filter(({ item }) => changes.has(item.itemId) || speakers.has(item.itemId)).map(nameOf),
  );
  const names = rows.map(nameOf);
  const { waits, entered } = waiting.admit(names, (before) => {
    const next = names.slice(names.indexOf(before)).find((name) => said.has(name));
    return next !== undefined && drawn.lacks(next) ? next : undefined;
  });
  const shown = waits.size === 0 ? rows : rows.filter((row) => !waits.has(nameOf(row)));
  const changed = shown === rows ? changes : speakersIn(shown).changes;
  const { lines, cameWith } = drawn.draw(
    shown.map(nameOf),
    new Set(shown.filter(({ item }) => changed.has(item.itemId)).map(nameOf)),
    said,
  );
  const itemsIn = (names: ReadonlySet<string>) =>
    names.size === 0 ? NO_ITEMS : itemIds(shown.filter((row) => names.has(nameOf(row))));
  return {
    shown,
    sentRows,
    landed,
    standing,
    speakers,
    changes: itemsIn(lines),
    cameWith: cameWith.size === 0 ? NO_PAIRS : itemPairs(shown, cameWith),
    entered: itemsIn(entered),
  };
}

const NO_ITEMS: ReadonlySet<string> = new Set();
const NO_PAIRS: ReadonlyMap<string, string> = new Map();

/** Pairs of row names as the pairs of their items' IDs, without those whose item is gone. */
function itemPairs(
  rows: readonly SaidItem[],
  names: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const items = new Map(rows.map(({ item }) => [rowOf(item), item.itemId]));
  return new Map(
    [...names].flatMap(([one, other]) => {
      const [from, to] = [items.get(one), items.get(other)];
      return from === undefined || to === undefined ? [] : [[from, to]];
    }),
  );
}

const itemIds = (rows: readonly SaidItem[]): ReadonlySet<string> =>
  new Set(rows.map(({ item }) => item.itemId));

/**
 * The changes of speaker that show a speaker line: those whose agent the project's list names, and
 * peer messages, which name their sender themselves. The list can arrive after the conversation;
 * until it does, the other changes have no name to show. The rows and what their heights hold for
 * (`rowRoom`) both take the lines from here.
 */
export function namedChanges(
  view: Pick<RoomView, "window" | "speakers" | "changes">,
  listed: readonly string[],
): ReadonlySet<string> {
  const names = new Set(listed);
  const named = new Set<string>();
  for (const { itemId, kind } of view.window.items) {
    if (!view.changes.has(itemId)) continue;
    if (kind === "peer_message" || names.has(view.speakers.get(itemId) ?? "")) named.add(itemId);
  }
  return named;
}

/**
 * Who says each item, and the items before which the speaker changes. A message from another
 * session always opens its sender's speaker line, with no card and no "From" (owner, 2026-12-06;
 * mockup ade-owner-feedback-0606, items 2 and 3): the line ends with the origin marker of a message
 * from another conversation, the lead's own included, and names a sender the core did not record by
 * the name its session gave. After a message from elsewhere, or from a sender not recorded, the
 * next item names its speaker again, so the marker covers that message alone and an agent's next
 * item never reads as part of it; after one from this conversation, the same agent continues. The
 * owner's message names its own sender too, so the agent's next item names its speaker again: a
 * message landing among an agent's tools read as that agent's (owner, 2026-12-05; pli_2d319229).
 * The lead stays unnamed until the first row of another agent, or from the start when `begun` says
 * that one spoke before these rows, or may have. An agent that joined and said nothing begins no
 * names, nor does a message from another conversation.
 */
function speakersOf(
  items: readonly SaidItem[],
  lead: string | null,
  senderOf: SenderOf,
  begun: boolean,
): { speakers: Map<string, string>; changes: Set<string> } {
  const speakers = new Map<string, string>();
  const changes = new Set<string>();
  let first = begun ? null : lead;
  let previous = first;
  for (const { item, agentId } of items) {
    const speaker =
      item.kind === "peer_message"
        ? senderOf(item)
        : spokenByAgent(item)
          ? (agentId ?? undefined)
          : undefined;
    if (spokenByAgent(item) && agentId !== lead) first = null;
    // After the owner's message, the agent is named again, unless the lead still speaks alone.
    if (item.kind === "user_message") {
      previous = first;
      continue;
    }
    if (item.kind === "peer_message") {
      if (speaker !== undefined) speakers.set(item.itemId, speaker);
      changes.add(item.itemId);
      previous = speaker === undefined || item.origin !== undefined ? null : speaker;
      continue;
    }
    if (speaker === undefined) continue;
    speakers.set(item.itemId, speaker);
    if (speaker !== previous) changes.add(item.itemId);
    previous = speaker;
  }
  return { speakers, changes };
}
