// ADR-0728: what the attention report shows about the session block a hosted launch appends to the
// provider's system prompt: a block that grew past its notice size, and a provider CLI too old to
// take it.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * The newest hosted launch's session block was longer than the notice size. Nothing was cut or
 * left out for its size; the item names what makes it long so derivation can place rules.
 */
export interface SessionBlockLargeAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "session_block_large";
  state: "observed";
  characters: number;
  threshold: number;
  rules: number;
  instructions: number;
  /** The three longest rules the block carried, longest first. */
  largestRules: { ruleId: string; characters: number }[];
  /** Rules with no narrower scope that derivation has not placed in `every_reply` (ADR-0729). */
  unplacedRules: number;
  launchedAt: string;
}

/**
 * The newest hosted launch of a provider whose installed CLI cannot take the session block: it
 * launched without it, and its sessions keep ADR-0719's delivery. Upgrading the CLI clears it.
 */
export interface SessionBlockUnsupportedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "session_block_unsupported";
  state: "observed";
  provider: string;
  /** The version the CLI reports, or null when it reports none. */
  version: string | null;
  launchedAt: string;
}

/**
 * The newest hosted launch of a provider could not tell whether its CLI takes the session block,
 * such as when its help text could not be read in time. It launched without the block, and its
 * sessions keep ADR-0719's delivery; nothing says the CLI is old, and the next launch asks again.
 */
export interface SessionBlockUncheckedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "session_block_unchecked";
  state: "observed";
  provider: string;
  version: string | null;
  /** A closed code: `help_timed_out`, `help_failed`, or `help_unrecognized`. */
  reason: string;
  launchedAt: string;
}
