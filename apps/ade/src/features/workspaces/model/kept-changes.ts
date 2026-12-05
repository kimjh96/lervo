import { create } from "zustand";

import { type ApplicationCommands, type ListCache, RequestFailure } from "../../../ports";
import { reloadWorkspaces } from "./controller";
import { useWorkspaceStore } from "./store";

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

/**
 * Restores the kept changes as a new workspace through the core (ADR-0671) and opens it: a new
 * branch from where the removed one ended, with the changes back uncommitted, and a new session.
 * The wait holds until the new workspace is selected, so the start screen never shows empty in
 * between. A refusal keeps the notice and names the core's code.
 */
export async function restoreKeptChanges(
  commands: ApplicationCommands,
  lists?: ListCache,
): Promise<void> {
  const { workspaceId, restoring } = useKeptChanges.getState();
  if (workspaceId === null || restoring) return;
  useKeptChanges.setState({ restoring: true, failure: null });
  try {
    const result = await commands.run("workspace.restore", { workspaceId });
    await reloadWorkspaces(commands, lists).catch(() => undefined);
    useWorkspaceStore.getState().select(result.workspaceId);
    useKeptChanges.setState({
      restore: null,
      workspaceId: null,
      uncertain: false,
      restoring: false,
    });
  } catch (failure) {
    const core = failure instanceof RequestFailure ? failure.parameters.coreCode : undefined;
    const code =
      typeof core === "string"
        ? core
        : failure instanceof RequestFailure
          ? failure.code
          : "workspace_restore_failed";
    useKeptChanges.setState({ restoring: false, failure: code });
  }
}
