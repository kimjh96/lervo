// Which @Name mentions in an agent's message a work record backs (Lervo ADE rooms, "The ADE";
// work record names, "A name that shows a hand-over").
import type { ConversationItem } from "@lervo/session-host-contract";
import { shallow } from "zustand/shallow";

import { turnLines } from "./turn-lines";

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

/** Whether two judgments say the same of a message, so its row need not be drawn again. */
export function sameJudgment(
  before: MentionJudgment | undefined,
  after: MentionJudgment | undefined,
): boolean {
  if (before === undefined || after === undefined) return before === after;
  const { backed: was, ...judged } = before;
  const { backed, ...now } = after;
  return shallow(judged, now) && shallow(was, backed);
}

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
 * The judgment of each agent message that a `work_mentions` line judges, by the message's item
 * ID. A line with `turn: "true"` judged the names of every agent message of its turn
 * (pli_6e2c6336), so it applies to each of them; it carries at most 15 names, since `turn` takes
 * one of its 16 values. A line without it, from a core before that, judged only the turn's last
 * message and applies only there. Which turn a line is about is `turnLines`'s; a later line about
 * the same turn replaces an earlier one. Without a line nothing is judged, and the message's names
 * stay as they are. `senderOf` names the agent of an item.
 */
export function mentionJudgments(
  items: readonly ConversationItem[],
  senderOf: (itemId: string) => string | null,
): Map<string, MentionJudgment> {
  const judgments = new Map<string, MentionJudgment>();
  for (const { line, messages } of turnLines(items, "work_mentions")) {
    const whole = line.parameters.turn === "true";
    const backed = backedOf(line.parameters);
    // A full line may have left some names out unjudged, so they stay plain pills.
    const judged = backed.size < MENTIONS_CARRIED - (whole ? 1 : 0);
    for (const message of whole ? messages : messages.slice(-1))
      judgments.set(message, { sender: senderOf(message), backed, atMs: line.createdAtMs, judged });
  }
  return judgments;
}
