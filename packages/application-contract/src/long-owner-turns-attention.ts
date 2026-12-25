// The owner's turns that were too long for a part of instruction capture. Only their number and
// the largest size are shown, never their text.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

export interface LongOwnerTurnCountV1 {
  count: number;
  /** The UTF-8 size of the longest one, in bytes. */
  largestBytes: number;
}

/**
 * `unkept`: too long to keep among the owner's turns, so no agent can quote them for a rule.
 * `unassessed`: kept for quoting, but too long for Lervo to read for rules itself. Each count
 * leaves seven days after its last turn; nothing waits on the owner.
 */
export interface OwnerTurnsTooLongAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_turns_too_long";
  state: "informational";
  unkept: LongOwnerTurnCountV1 | null;
  unassessed: LongOwnerTurnCountV1 | null;
  /** The earliest turn either count holds. */
  since: string;
}
