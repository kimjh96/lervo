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
 * Interleaves the lead's window with the sessions of the agents that joined, by time. A delivered
 * turn repeats a message the timeline already shows, so a peer message leaves a room's timeline,
 * unless it crossed from another conversation (its `origin`), which nothing here repeats
 * (ADR-0670). The owner's turn sent to several agents shows once, however late the last one joined. A member's items older than the lead's
 * window wait until that window reaches them, so earlier pages stay in order. A conversation
 * without members is the lead's window unchanged.
 */
export function roomView(
  lead: ConversationWindow,
  leadAgentId: string | null,
  members: readonly MemberLane[],
): RoomView {
  if (members.length === 0) return { window: lead, speakers: new Map(), changes: new Set() };
  const start = lead.hasEarlier ? (lead.items[0]?.createdAtMs ?? 0) : 0;
  const tagged: { item: ConversationItem; agentId: string | null; order: number }[] = [];
  lead.items.forEach((item, order) => tagged.push({ item, agentId: leadAgentId, order }));
  for (const member of members)
    member.window.items.forEach((item, order) => {
      if (item.createdAtMs < start) return;
      tagged.push({
        item: { ...item, itemId: `${member.sessionId}:${item.itemId}` },
        agentId: member.agentId,
        order: lead.items.length + order,
      });
    });
  // Each owner's turn shown so far: its text, the sessions that hold a copy, and the latest copy.
  const owner: { text: string; lanes: Set<string | null>; at: number }[] = [];
  const kept = tagged
    .toSorted((a, b) => a.item.createdAtMs - b.item.createdAtMs || a.order - b.order)
    .filter(({ item, agentId }) => {
      if (item.kind === "peer_message") return item.origin !== undefined;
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
        return false;
      }
      owner.push({ text: item.text, lanes: new Set([agentId]), at: item.createdAtMs });
      return true;
    });
  const speakers = new Map<string, string>();
  const changes = new Set<string>();
  let previous: string | null = null;
  for (const { item, agentId } of kept) {
    if (item.kind === "user_message") {
      previous = null;
      continue;
    }
    if (!spokenByAgent(item) || agentId === null) continue;
    speakers.set(item.itemId, agentId);
    if (agentId !== previous) changes.add(item.itemId);
    previous = agentId;
  }
  return {
    window: { ...lead, items: kept.map(({ item }) => item) },
    speakers,
    changes,
  };
}
