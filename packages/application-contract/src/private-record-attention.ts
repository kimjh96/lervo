// Private records that were there and did not read, and were kept instead of replaced.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Lervo keeps small private records, such as each agent's weekly memory size and the turn checks.
 * One that is over its reader's bound, not JSON, not a file, JSON its reader does not know, or a
 * file no permission opens is moved aside whole and its reader starts again from nothing, so what
 * that record told is missing until someone restores it.
 * One item for all of them; each leaves it 30 days after it was moved, or once its kept file is
 * restored or removed.
 */
export interface PrivateRecordsSetAsideAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "private_records_set_aside";
  state: "observed";
  /** Every record kept aside; `records` names the newest of them. */
  count: number;
  records: {
    /** From the repository root, or absolute for a record of its knowledge store view. */
    path: string;
    keptAt: string;
    /**
     * Over the reader's bound, not JSON, not a regular file, JSON its reader does not know, or a
     * file no permission opens.
     */
    reason: "size" | "json" | "file" | "shape" | "access";
    at: string;
  }[];
  /** When the oldest was moved. */
  since: string;
  ageSeconds: number;
}
