// What the attention report shows when a source it reads for owner-rule capture is there and does
// not read, so the report never takes it for an empty one.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

export type InstructionCaptureSourceCodeV1 =
  | "instruction_candidates_unreadable"
  | "instruction_capture_state_unreadable"
  | "held_owner_rules_unreadable"
  | "instruction_capture_queue_unreadable"
  | "applied_owner_rules_unreadable"
  | "owner_rule_store_unreadable"
  | "rule_apply_authority_unreadable"
  | "instruction_apply_failures_unreadable"
  | "owner_rule_folder_capacity_unreadable"
  | "terminal_texts_unreadable"
  | "dropped_owner_words_unreadable"
  | "long_owner_turns_unreadable"
  | "rule_sources_unreadable";

/** One item per source that does not read; it goes once the source reads again. */
export interface InstructionCaptureSourceUnreadableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "instruction_capture_source_unreadable";
  state: "observed";
  code: InstructionCaptureSourceCodeV1;
  /** Relative to the repository, absolute in the owner's Lervo home; null for the knowledge store. */
  path: string | null;
  /** Each code the read failed with, such as `EACCES`, separated by commas; null when it gave none. */
  cause: string | null;
  /** How many of the source's records do not read; null when nothing of it could be read. */
  unreadRecords: number | null;
}
