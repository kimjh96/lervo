// One conversation from its agents' sessions (Lervo ADE rooms, "The ADE").
import type { ConversationItem } from "@lervo/session-host-contract";

import type { ConversationWindow } from "./window";

/** An agent that joined the conversation, and what its own session holds. */
export interface MemberLane {
  readonly agentId: string;
  readonly sessionId: string;
  readonly window: ConversationWindow;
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

function spokenByAgent(item: ConversationItem): boolean {
  return item.kind === "agent_message" || item.kind === "tool_activity" || item.kind === "question";
}

/**
 * Each member's item under the ID the room gives it, by the item its session holds. One timeline
 * keeps it across its views, so an item that did not change stays the same object, and what is
 * worked out from it once, such as its row's height, is not worked out again for each streamed
 * word (Orin, pli_286368c8).
 */
export type MemberItems = WeakMap<ConversationItem, ConversationItem>;

/** `item` under an ID no other session's item has. */
function memberItem(sessionId: string, item: ConversationItem, known: MemberItems) {
  const itemId = `${sessionId}:${item.itemId}`;
  const kept = known.get(item);
  if (kept?.itemId === itemId) return kept;
  const named = { ...item, itemId };
  known.set(item, named);
  return named;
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
 * earlier pages stay in order. A conversation without members keeps the lead's window as it is.
 * `memberItems` holds the members' items an earlier view of the same timeline named.
 */
export function roomView(
  lead: ConversationWindow,
  leadAgentId: string | null,
  members: readonly MemberLane[],
  senderOf: SenderOf = recordedSender,
  memberItems: MemberItems = new WeakMap(),
): RoomView {
  if (members.length === 0) {
    const { speakers, changes } = speakersOf(
      lead.items.map((item) => ({ item, agentId: leadAgentId })),
      leadAgentId,
      senderOf,
    );
    return { window: lead, speakers, changes, lanes: lead.items, copies: new Map() };
  }
  const start = lead.hasEarlier ? (lead.items[0]?.createdAtMs ?? 0) : 0;
  const tagged: { item: ConversationItem; agentId: string | null; order: number }[] = [];
  lead.items.forEach((item, order) => tagged.push({ item, agentId: leadAgentId, order }));
  for (const member of members)
    member.window.items.forEach((item, order) => {
      if (item.createdAtMs < start) return;
      tagged.push({
        item: memberItem(member.sessionId, item, memberItems),
        agentId: member.agentId,
        order: lead.items.length + order,
      });
    });
  // Each owner's turn shown so far: its text, the sessions that hold a copy, the latest copy, and
  // the copy shown.
  const owner: { text: string; lanes: Set<string | null>; at: number; shown: string }[] = [];
  const copies = new Map<string, string>();
  const sorted = tagged
    .toSorted((a, b) => a.item.createdAtMs - b.item.createdAtMs || a.order - b.order)
    // A message that crossed from another conversation shows; a peer message within the room
    // repeats what the timeline shows.
    .filter(({ item }) => item.kind !== "peer_message" || item.origin !== undefined);
  const kept = sorted.filter(({ item, agentId }) => {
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
  const { speakers, changes } = speakersOf(kept, null, senderOf);
  return {
    window: { ...lead, items: kept.map(({ item }) => item) },
    speakers,
    changes,
    lanes: sorted.map(({ item }) => item),
    copies,
  };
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
 * `first` is the speaker the timeline starts with unnamed: the lead's, alone, or nobody's in a
 * room.
 */
function speakersOf(
  items: readonly { item: ConversationItem; agentId: string | null }[],
  first: string | null,
  senderOf: SenderOf,
): { speakers: Map<string, string>; changes: Set<string> } {
  const speakers = new Map<string, string>();
  const changes = new Set<string>();
  let previous = first;
  for (const { item, agentId } of items) {
    const speaker =
      item.kind === "peer_message"
        ? senderOf(item)
        : spokenByAgent(item)
          ? (agentId ?? undefined)
          : undefined;
    // After the owner's message, the timeline starts again from its first speaker: alone, the lead
    // stays unnamed.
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
