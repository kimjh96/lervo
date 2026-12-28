// What the attention report shows of linked worktrees that still hold a self-contained hook.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

export interface LinkedWorktreeHookV1 {
  /** The worktree: an absolute path on this host. */
  path: string;
  /** `unreadable`: something stands at the hook's path, and Lervo could not tell what. */
  state: "outdated" | "unreadable";
  /** The command that updates this worktree's hooks from any folder; null while unreadable. */
  command: string | null;
}

/**
 * Linked worktrees whose terminal hook is the self-contained program Lervo generated before
 * ADR-0539. Such a hook runs its own old code, so it can leave out the owner's rules, and it cannot
 * say so itself. One item per repository; Lervo never writes those checkouts on its own.
 */
export interface LinkedWorktreeHooksOutdatedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "linked_worktree_hooks_outdated";
  state: "observed";
  /** Outdated ones first, at most sixteen. */
  worktrees: LinkedWorktreeHookV1[];
  /** Worktrees that hold a self-contained hook; null when Git could not list the worktrees. */
  outdated: number | null;
  /** Worktrees whose hook Lervo could not read; null when Git could not list the worktrees. */
  unreadable: number | null;
}
