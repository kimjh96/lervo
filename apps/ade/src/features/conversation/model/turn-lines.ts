// The agent messages of the turn each of the core's lines about a turn comes after, such as
// `work_mentions` and `work_next`.
import type { ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";
import { endsTurn } from "./shown-items";

export type CoreLine = Extract<ConversationItem, { kind: "lervo_notice" }>;

/** A line of the core's and the agent messages of the turn it is about, in order. */
export interface TurnLine {
  readonly line: CoreLine;
  readonly messages: readonly string[];
}

/** The agent messages of one session's running or last turn, and whether that turn ended. */
interface LaneTurn {
  readonly messages: string[];
  ended: boolean;
}

/**
 * Each line with `code` and the agent messages of the turn it is about. The core sends such a line
 * once a turn ends, after the turn's last agent message in that session. A turn's messages run from
 * its first agent message after a `turn_ended` mark, the owner's message, or, in a session that
 * marks no turn end, a delivered message, or a line about the turn before; they never reach across
 * the owner's next message. Whether a session marks its turn ends is a property of its host, which
 * marks the first turn's end too, so any mark among the items says so for every turn there, the
 * first one and the first one a trimmed window shows included. A later line about the same turn is
 * about the same messages, as a held end's correction is (pli_9b55c606). A line with no agent
 * message of its turn before it is left out.
 */
export function turnLines(items: readonly ConversationItem[], code: string): TurnLine[] {
  const lines: TurnLine[] = [];
  const turns = new Map<string, LaneTurn>();
  // The sessions whose turn ends are marked, where a delivered message may come mid-turn.
  const marked = new Set(items.filter(endsTurn).map((item) => laneOf(item.itemId)));
  for (const item of items) {
    const lane = laneOf(item.itemId);
    const turn = turns.get(lane);
    if (item.kind === "agent_message") {
      if (turn === undefined || turn.ended)
        turns.set(lane, { messages: [item.itemId], ended: false });
      else turn.messages.push(item.itemId);
    } else if (item.kind === "user_message") turns.delete(lane);
    else if (endsTurn(item)) {
      if (turn !== undefined) turn.ended = true;
    } else if (item.kind === "peer_message") {
      if (turn !== undefined && !marked.has(lane)) turn.ended = true;
    } else if (item.kind === "lervo_notice" && item.code === code) {
      if (turn === undefined) continue;
      lines.push({ line: item, messages: [...turn.messages] });
      // The line comes once the turn ended, so the next agent message starts another turn even
      // where the room's timeline holds no mark or message between them.
      turn.ended = true;
    }
  }
  return lines;
}
