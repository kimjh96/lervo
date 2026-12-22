// What Lervo tells the owner of the launch-record files it could not read (ADR-0869).
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Lervo's records of prepared sessions did not read as a whole, so it kept the file under another
 * name and went on from the records that did. It never blocks. One item for the host, shown in
 * every project; it leaves once the owner removed the files.
 */
export interface LaunchRecordsSetAsideAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "launch_records_set_aside";
  state: "action_required";
  /**
   * The kept files, oldest first: absolute paths on this host. Null when their folder could not be
   * listed, so whether any is kept is unknown.
   */
  paths: string[] | null;
  /** How many Lervo keeps; past it the oldest leave. */
  limit: number;
  /** When the oldest kept file was set aside; null when that is unknown. */
  since: string | null;
}
