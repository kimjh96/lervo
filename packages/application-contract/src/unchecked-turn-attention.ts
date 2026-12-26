// ADR-0981: what the attention report shows when a turn ended unchecked and Lervo could not keep its
// check for later either.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * A session's turn that ended with its changes unchecked against other conversations' work, and
 * whose wait for a later check could not be written, so the resident does not check it again. One
 * item per session, gone once a turn end of that session is checked, or seven days after `since`.
 */
export interface TurnLeftUncheckedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "turn_left_unchecked";
  state: "observed";
  /** The checkout whose changes are unchecked. */
  path: string;
  /** Why the check could not run, such as `repository_registry_invalid`. */
  code: string;
  /** Why the wait could not be written, such as `turn_check_wait_unrecorded`. */
  unrecorded: string;
  since: string;
}

/**
 * The record of such turns exists and does not read: which turns ended unchecked is unknown, never
 * none. Lervo never writes over the record, so the item stays until the record is removed.
 */
export interface UncheckedTurnsUnreadableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "unchecked_turns_unreadable";
  state: "observed";
  /** The record, relative to the repository. */
  path: string;
}
