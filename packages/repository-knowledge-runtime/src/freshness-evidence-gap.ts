/**
 * ADR-1070: why a finding's evidence or its dependencies could not be observed, so a finding no
 * call is made for says what stopped it and at which path.
 */
export type FreshnessEvidenceGapReason =
  /** The document's own name marks a possible secret, so its text is never sent. */
  | "document_not_readable"
  /** A changed path is private, sensitive, or a store record, so its change is never sent. */
  | "changed_path_not_readable"
  /** A changed path has bytes that are no text, or none that fit, so nothing tells its change. */
  | "changed_path_without_evidence"
  /** More changed paths than one witness binds. */
  | "too_many_changed_paths"
  /** A changed directory has no verified revision to list its changes from. */
  | "directory_without_verified_revision"
  /** Git holds a link or a submodule at this path or below it, which is never read. */
  | "changed_path_not_file_or_directory"
  /** Git did not answer for this path. */
  | "changed_path_unreadable"
  /** Changed, cited, and linked paths together are more than one witness binds. */
  | "too_many_dependency_paths"
  /** Git holds a link or a submodule at one of these paths, which is never bound. */
  | "dependency_not_file_or_directory"
  /** The knowledge policy the judgment is bound to could not be read. */
  | "knowledge_policy_unreadable"
  /** Git did not answer while the dependencies were bound. */
  | "dependencies_unreadable"
  /** The checkout holds an uncommitted edit at this path, so its bytes are not the ones judged. */
  | "dependency_edited_in_checkout"
  /** The path is not what was bound: HEAD, the policy, or a file moved on while it was read. */
  | "dependency_moved_on";

export interface FreshnessEvidenceGap {
  reason: FreshnessEvidenceGapReason;
  /** The path it is about; null when it is about all of them together. */
  path: string | null;
}
