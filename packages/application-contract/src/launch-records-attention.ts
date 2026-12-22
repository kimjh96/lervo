// What Lervo tells the owner of the launch-record files it could not read (ADR-0869).
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/** One damaged file Lervo kept, with what came back from it. */
export interface LaunchRecordsRestoreV1 {
  /** Where the file is kept: an absolute path on this host. */
  path: string;
  setAsideAt: string;
  /** Open conversations that stayed in the list; null when unknown. */
  restored: number | null;
  /**
   * Conversations that may be lost: those the file still names whose record did not read. One may
   * instead be an agent's part in a conversation, or a removed one, when the damage took the field
   * that says so. Null when unknown.
   */
  maybeLost: number | null;
  /** The first of those. The title is the owner's, else the branch; null when neither is known. */
  named: { workspaceId: string; title: string | null }[];
  /** Whether more may be lost that nothing names. */
  mayMissMore: boolean;
}

/**
 * Lervo's records of prepared sessions did not read as a whole, so it kept the file under another
 * name and went on from the records that did. It never blocks. One item for the host, shown in
 * every project, after the fact: it leaves once the owner has seen it. Only a folder that cannot be
 * listed asks something of the owner.
 */
export interface LaunchRecordsSetAsideAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "launch_records_set_aside";
  state: "action_required" | "informational";
  /** The files, oldest first. Null when their folder could not be listed. */
  files: LaunchRecordsRestoreV1[] | null;
  /** How many files Lervo keeps; past it the oldest leave. */
  limit: number;
  /** When the oldest unseen file was set aside; null when that is unknown. */
  since: string | null;
}
