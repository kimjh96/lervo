/** What a snapshot of a checkout names: its files, their revision, and Git's coordinates beside them. */
export interface RepositorySnapshot {
  revision: string;
  files: Readonly<Record<string, string>>;
  commits?: Readonly<Record<string, string>>;
  /** The commits a merge still waiting for its own commit was bringing in; absent without one. */
  mergeHeads?: readonly string[];
  /**
   * What stands at the top as Git's own entry, which `files` and the revision leave out; null
   * without one. In a linked worktree it names the Git folder, so it differs between checkouts.
   */
  gitEntry?: string | null;
}
