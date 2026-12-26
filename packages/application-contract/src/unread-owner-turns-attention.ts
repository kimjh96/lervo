// The owner's messages that left the full capture queue before Lervo read them for rules. Only
// their number is shown, never their text.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/** Kept for quoting for seven days; the count leaves seven days after the last one. */
export interface OwnerTurnsUnreadAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_turns_unread";
  state: "informational";
  count: number;
  /** When the first message of the count left the queue. */
  since: string;
}
