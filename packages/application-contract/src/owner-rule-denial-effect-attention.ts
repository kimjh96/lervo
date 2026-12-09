// ADR-0761, the after-the-fact audit of denied effects: what an agent turn did that a `tool_call`
// denial in force should have refused, read from the turn's own tool results, never the forge;
// and the agent turns the audit could not read whole, so a turn it never read is not passed.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * One agent session did what one owner rule's denial refuses, and the call ran: the pre-tool hook
 * missed it. It clears once the audit record holds no such effect of that session and rule, two
 * days after the turn.
 */
export interface OwnerRuleDenialMissedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_rule_denial_missed";
  state: "observed";
  agentId: string;
  /** The digest of the provider's session ID, as the rule's point results name it. */
  sessionDigest: string;
  provider: string;
  ruleId: string;
  title: string;
  /** The denial's exact check text, such as `deny github_review`. */
  check: string;
  /** Effects of the session the denial refuses, across its audited turns. */
  count: number;
  firstAt: string;
  /**
   * The first effect, at most 300 characters: `ran unrefused: <what the check refuses>`,
   * `posted <url>`, or `changed <path> while the call ran, under <dir>`.
   */
  firstEffect: string;
}

/**
 * Agent turns of the last two days the audit could not read whole: the provider records no tool
 * output Lervo reads, the turn's transcript could not be read, only its last part was read, or a
 * denied directory's walk could not read every entry. Also raised, with every count 0, when the
 * audit's own record could not be read, since Lervo writes nothing over bytes it could not read.
 */
export interface DenialEffectsUnauditedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "denial_effects_unaudited";
  state: "observed";
  /** Turns not read at all, by why: `provider` and `transcript`. */
  provider: number;
  transcript: number;
  /** Turns read only in their last part, longer than a judgment reads. */
  tail: number;
  /** Turns read whole or in part whose denied directory the walk could not read whole. */
  paths: number;
  /**
   * Turns in which an entry under a denied directory changed while a call ran, and nothing of the
   * call ties the change to it, so whether the call made it is not known; 0 when the record could
   * not be read.
   */
  unattributed: number;
  /** The oldest such turn's end, or null when the record could not be read. */
  since: string | null;
  /** The record's path when it could not be read; null when it was read. */
  unreadableRecord: string | null;
}
