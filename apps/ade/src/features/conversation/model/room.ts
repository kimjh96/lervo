// One conversation from its agents' sessions (Lervo ADE rooms, "The ADE").
import type { ConversationItem } from "@lervo/session-host-contract";

import { NamesBegin } from "./names-begin";
import { hasRow, withRows } from "./row-begins";
import type { ConversationWindow } from "./window";

/** An agent that joined the conversation, and what its own session holds. */
export interface MemberLane {
  readonly agentId: string;
  readonly sessionId: string;
  readonly window: ConversationWindow;
}

/** What the timeline takes of a joined agent's lane: whose session it is, and its items. */
export interface MemberRows extends Pick<MemberLane, "agentId" | "sessionId"> {
  readonly window: Pick<ConversationWindow, "items" | "hasEarlier">;
}

/** A joined agent's items as the timeline names them, by the item its session holds. */
export type LaneItems = WeakMap<ConversationItem, ConversationItem>;

/**
 * A joined agent's item under the name the timeline gives it, which carries its session. It stays
 * the same object while the session's item does, so its row is not drawn again for what arrives.
 */
function laneItem(named: LaneItems, sessionId: string, item: ConversationItem): ConversationItem {
  const itemId = `${sessionId}:${item.itemId}`;
  const known = named.get(item);
  if (known?.itemId === itemId) return known;
  const made = { ...item, itemId };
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
   * Every session's items in time order, the owner's copies the timeline folds included, so what
   * each session followed its question with stays known (Orin, pli_18e385d1).
   */
  readonly lanes: readonly ConversationItem[];
  /** Each folded copy of the owner's turn, by its item ID, to the copy the timeline shows. */
  readonly copies: ReadonlyMap<string, string>;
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
 * joined. A member's items older than the lead's window wait until that window reaches them, so
 * earlier pages stay in order. A reply without words has no row in it, and names no speaker, until
 * it has one (`hasRow`).
 * Whoever works the timeline out again as items arrive gives the same `named` and `begin` each time.
 */
export function roomView(
  lead: ConversationWindow,
  leadAgentId: string | null,
  members: readonly MemberRows[],
  senderOf: SenderOf = recordedSender,
  named: LaneItems = new WeakMap(),
  begin: NamesBegin = new NamesBegin(),
): RoomView {
  if (members.length === 0) {
    const items = withRows(lead.items);
    const { speakers, changes } = speakersOf(
      items.map((item) => ({ item, agentId: leadAgentId })),
      leadAgentId,
      senderOf,
      { begin, earlier: false },
    );
    return {
      window: items === lead.items ? lead : { ...lead, items },
      speakers,
      changes,
      lanes: lead.items,
      copies: new Map(),
    };
  }
  const start = lead.hasEarlier ? (lead.items[0]?.createdAtMs ?? 0) : 0;
  const tagged: {
    item: ConversationItem;
    agentId: string | null;
    order: number;
    row: boolean;
  }[] = [];
  lead.items.forEach((item, order, items) =>
    tagged.push({ item, agentId: leadAgentId, order, row: hasRow(items, order) }),
  );
  // Whether another agent spoke before these rows, or may have, since its own beginning is unread.
  let earlier = false;
  for (const member of members) {
    const other = member.agentId !== leadAgentId;
    if (other && member.window.hasEarlier) earlier = true;
    member.window.items.forEach((item, order, items) => {
      if (item.createdAtMs < start) {
        if (other && spokenByAgent(item) && hasRow(items, order)) earlier = true;
        return;
      }
      tagged.push({
        item: laneItem(named, member.sessionId, item),
        agentId: member.agentId,
        order: lead.items.length + order,
        row: hasRow(items, order),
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
  const kept = sorted.filter(({ item, agentId, row }) => {
    if (!row) return false;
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
  const { speakers, changes } = speakersOf(kept, leadAgentId, senderOf, { begin, earlier });
  return {
    window: { ...lead, items: kept.map(({ item }) => item) },
    speakers,
    changes,
    lanes: sorted.map(({ item }) => item),
    copies,
  };
}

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
 * The lead stays unnamed until names begin (`NamesBegin`), with the first row of another agent; an
 * agent that joined and said nothing begins none, nor does a message from another conversation.
 */
function speakersOf(
  items: readonly { item: ConversationItem; agentId: string | null }[],
  lead: string | null,
  senderOf: SenderOf,
  { begin, earlier }: { begin: NamesBegin; earlier: boolean },
): { speakers: Map<string, string>; changes: Set<string> } {
  const speakers = new Map<string, string>();
  const changes = new Set<string>();
  let begunAtMs: number | undefined;
  let aloneUntilMs: number | undefined;
  let previous = lead;
  for (const { item, agentId } of items) {
    const speaker =
      item.kind === "peer_message"
        ? senderOf(item)
        : spokenByAgent(item)
          ? (agentId ?? undefined)
          : undefined;
    if (begunAtMs === undefined) {
      const another = spokenByAgent(item) && agentId !== lead;
      if (another || begin.begun(item.createdAtMs, earlier)) {
        begunAtMs = item.createdAtMs;
        previous = null;
      } else aloneUntilMs = item.createdAtMs;
    }
    // After the owner's message, the agent is named again, unless the lead still speaks alone.
    if (item.kind === "user_message") {
      previous = begunAtMs === undefined ? lead : null;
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
  begin.drew(aloneUntilMs, begunAtMs);
  return { speakers, changes };
}
