// What the attention report shows of linked worktrees whose terminal hooks an upgrade must repair.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

export interface LinkedWorktreeHookV1 {
  /** The worktree: an absolute path on this host. */
  path: string;
  /**
   * `interrupted`: a Lervo write was cut off there and the hooks are not current. `unreadable`:
   * Lervo could not read the hooks, or whether a write was cut off there.
   */
  state: "interrupted" | "outdated" | "unreadable";
  /** The command that updates this worktree's hooks from any folder; null while unreadable. */
  command: string | null;
}

/**
 * Linked worktrees whose terminal hook is the self-contained program Lervo generated before
 * ADR-0539. Such a hook runs its own old code, so it can leave out the owner's rules, and it cannot
 * say so itself. A worktree where a write was cut off can hold hooks of two versions, or none that
 * runs. One item per repository; Lervo never writes those checkouts on its own.
 */
export interface LinkedWorktreeHooksOutdatedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "linked_worktree_hooks_outdated";
  state: "observed";
  /** Interrupted ones first, then outdated ones, at most sixteen. */
  worktrees: LinkedWorktreeHookV1[];
  /** Worktrees where a cut-off write left hooks that are not current; null like the others. */
  interrupted: number | null;
  /** Other worktrees that hold a self-contained hook; null when Git could not list the worktrees. */
  outdated: number | null;
  /** Worktrees whose hook Lervo could not read; null when Git could not list the worktrees. */
  unreadable: number | null;
}
