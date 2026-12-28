/**
 * ADR-1070: why a finding's evidence or its dependencies could not be observed, so a finding no
 * call is made for says what stopped it and at which path.
 */
export type FreshnessEvidenceGapReason =
  /** A changed path is private, sensitive, or a store record, so its change is never sent. */
  | "changed_path_not_readable"
  /** More changed paths than one witness binds. */
  | "too_many_changed_paths"
  /** A changed directory has no verified revision to list its changes from. */
  | "directory_without_verified_revision"
  /** Git did not answer for this path, or holds something else than a file or a directory there. */
  | "changed_path_unreadable"
  /** Changed, cited, and linked paths together are more than one witness binds. */
  | "too_many_dependency_paths"
  /** Git or the knowledge policy did not answer while the dependencies were bound. */
  | "dependencies_unreadable";

export interface FreshnessEvidenceGap {
  reason: FreshnessEvidenceGapReason;
  /** The path it is about; null when it is about all of them together. */
  path: string | null;
}
