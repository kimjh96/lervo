// pli_47954897: what the attention report shows when a detached worker's kept failures do not read.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * The private record where a worker nobody reads the output of keeps its failing steps exists and cannot be read,
 * so whether the worker is failing is unknown, never none. The worker's next run that keeps an
 * outcome replaces the record whole, which removes the item.
 */
export interface DetachedRunRecordUnreadableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "detached_run_record_unreadable";
  state: "observed";
  /** The worker that keeps the record. */
  worker:
    "knowledge_observer" | "turn_settlement" | "owner_turn_work" | "knowledge_lifecycle_recording";
  /** The record, relative to the evidence root. */
  path: string;
  /**
   * `file`: it is not a regular file, is over 16 KiB, or does not open or parse as JSON; `shape`:
   * it or one of its steps is not a schema 1 record this CLI reads.
   */
  reason: "file" | "shape";
}
