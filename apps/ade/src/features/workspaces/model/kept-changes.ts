import { create } from "zustand";

/**
 * The changes the last removal kept, which the start screen shows until the person dismisses it,
 * restores them, or removes another workspace: the removed workspace, the Git command that brings
 * them back by hand, and a running restore or its failure.
 */
export const useKeptChanges = create<{
  restore: string | null;
  workspaceId: string | null;
  /**
   * Whether the removal's answer was lost, as a loaded core that finished it late leaves it, so
   * whether it kept changes is not known; `workspace.restore` finds them by the workspace if it did
   * (pli_fb018db9).
   */
  uncertain: boolean;
  restoring: boolean;
  /** The core's code for a restore it refused, such as `retired_changes_missing`. */
  failure: string | null;
  dismiss: () => void;
}>((set) => ({
  restore: null,
  workspaceId: null,
  uncertain: false,
  restoring: false,
  failure: null,
  dismiss: () => set({ restore: null, workspaceId: null, uncertain: false, failure: null }),
}));

/** The sentence the kept changes' notice says, by what happened. */
export type KeptSentence = "kept" | "maybe" | "none" | "missing" | "notRetired" | "failed";

/** What the kept changes' notice shows: nothing, or its sentence and whether it can copy the command. */
export function keptNotice(state: {
  restore: string | null;
  uncertain: boolean;
  failure: string | null;
}): { sentence: KeptSentence; copies: boolean } | null {
  if (state.restore === null && !state.uncertain) return null;
  const copies = state.restore !== null;
  if (state.failure === null) return { sentence: state.uncertain ? "maybe" : "kept", copies };
  // A removal whose answer was lost may have kept nothing at all.
  if (state.uncertain && state.failure === "retired_changes_missing")
    return { sentence: "none", copies };
  if (state.failure === "retired_changes_missing") return { sentence: "missing", copies };
  if (state.failure === "workspace_not_retired") return { sentence: "notRetired", copies };
  return { sentence: "failed", copies };
}

/**
 * The refusals no retry can change: the kept copy is gone, or the workspace was never removed.
 * After one, the notice offers only Dismiss, since Restore and the restore command cannot work
 * (Lervo ADE craft rules, 13); after any other, Restore stays as the retry.
 */
const FINAL_RESTORE_FAILURES: ReadonlySet<string> = new Set([
  "retired_changes_missing",
  "workspace_not_retired",
]);

/** Whether pressing Restore again can succeed after the core refused with `code`. */
export function restoreRetryable(code: string): boolean {
  return !FINAL_RESTORE_FAILURES.has(code);
}
