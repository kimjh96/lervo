// Which @Name mentions in an agent's message a work record backs (Lervo ADE rooms, "The ADE";
// work record names, "A name that shows a hand-over").
import type { ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";

/** The most backed names one `work_mentions` line carries. */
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

/**
 * The judgment of each agent message that a `work_mentions` line follows, by the message's item
 * ID. The core sends the line once a turn ends, after the turn's last agent message in that
 * session, so the line belongs to the last agent message of its own session before it, and never
 * to one before the owner's next turn there. Without a line nothing is judged, and the message's
 * names stay as they are. `senderOf` names the agent of an item.
 */
export function mentionJudgments(
  items: readonly ConversationItem[],
  senderOf: (itemId: string) => string | null,
): Map<string, MentionJudgment> {
  const judgments = new Map<string, MentionJudgment>();
  const lastMessage = new Map<string, string>();
  for (const item of items) {
    const lane = laneOf(item.itemId);
    if (item.kind === "agent_message") lastMessage.set(lane, item.itemId);
    else if (item.kind === "user_message") lastMessage.delete(lane);
    else if (item.kind === "lervo_notice" && item.code === "work_mentions") {
      const message = lastMessage.get(lane);
      if (message === undefined) continue;
      const backed = backedOf(item.parameters);
      judgments.set(message, {
        sender: senderOf(message),
        backed,
        atMs: item.createdAtMs,
        judged: backed.size < MENTIONS_CARRIED,
      });
    }
  }
  return judgments;
}
