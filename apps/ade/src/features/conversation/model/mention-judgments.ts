// Which @Name mentions in an agent's message a work record backs (Lervo ADE rooms, "The ADE";
// work record names, "A name that shows a hand-over").
import type { ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";
import { endsTurn } from "./shown-items";

/** The most values one `work_mentions` line carries (core-link contract). */
export const MENTIONS_CARRIED = 16;

/** What the core judged of the mentions in one agent message. */
export interface MentionJudgment {
  /** The agent that wrote the message, whose own name is never judged; null when unknown. */
  readonly sender: string | null;
  /** The work record each backed agent's name opens, by agent ID. */
  readonly backed: ReadonlyMap<string, string>;
  /** When the core judged the names: the time of its `work_mentions` line. */
  readonly atMs: number;
  /**
   * Whether the names the line leaves out are unbacked. A full line may have left some out
   * unjudged, so they stay plain pills.
   */
  readonly judged: boolean;
}

/**
 * Whether a mention of `agentId` called nobody: the core judged the message, the name is not the
 * sender's own, and no work record backs it. Anything else stays today's pill.
 */
export const isUnsent = (agentId: string, judgment: MentionJudgment | null): boolean =>
  judgment !== null &&
  judgment.judged &&
  agentId !== judgment.sender &&
  !judgment.backed.has(agentId);

/** The backed names a `work_mentions` line carries: `mention0` to `mention15`, `<agent> <item>`. */
function backedOf(parameters: Readonly<Record<string, unknown>>): Map<string, string> {
  const backed = new Map<string, string>();
  for (let index = 0; index < MENTIONS_CARRIED; index += 1) {
    const value = parameters[`mention${index}`];
    if (typeof value !== "string") continue;
    const [agentId, itemId] = value.split(" ");
    if (agentId !== undefined && itemId !== undefined && !backed.has(agentId))
      backed.set(agentId, itemId);
  }
  return backed;
}

/** The agent messages of one session's running or last turn, and whether that turn ended. */
interface LaneTurn {
  readonly messages: string[];
  ended: boolean;
}

/**
 * The judgment of each agent message that a `work_mentions` line judges, by the message's item
 * ID. The core sends the line once a turn ends, after the turn's last agent message in that
 * session. A line with `turn: "true"` judged the names of every agent message of the turn
 * (pli_6e2c6336), so it applies to each of them; it carries at most 15 names, since `turn` takes
 * one of its 16 values. A line without it, from a core before that, judged only the turn's last
 * message and applies only there. A turn's messages run from its first agent message after a
 * `turn_ended` mark, the owner's message, or, in a session that marks no turn end, a delivered
 * message, or a line about the turn before; they never reach across the owner's next message.
 * Whether a session marks its turn ends is a property of its host, which marks the first turn's end
 * too, so any mark among the items says so for every turn there, the first one and the first one a
 * trimmed window shows included. A later line about the same turn replaces an earlier one, as a
 * held end's correction does (pli_9b55c606). Without a line nothing is judged, and the message's
 * names stay as they are. `senderOf` names the agent of an item.
 */
export function mentionJudgments(
  items: readonly ConversationItem[],
  senderOf: (itemId: string) => string | null,
): Map<string, MentionJudgment> {
  const judgments = new Map<string, MentionJudgment>();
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
    } else if (item.kind === "lervo_notice" && item.code === "work_mentions") {
      const last = turn?.messages.at(-1);
      if (turn === undefined || last === undefined) continue;
      const whole = item.parameters.turn === "true";
      const backed = backedOf(item.parameters);
      // A full line may have left some names out unjudged, so they stay plain pills.
      const judged = backed.size < MENTIONS_CARRIED - (whole ? 1 : 0);
      for (const message of whole ? turn.messages : [last])
        judgments.set(message, {
          sender: senderOf(message),
          backed,
          atMs: item.createdAtMs,
          judged,
        });
      // The line comes once the turn ended, so the next agent message starts another turn even
      // where the room's timeline holds no mark or message between them.
      turn.ended = true;
    }
  }
  return judgments;
}
