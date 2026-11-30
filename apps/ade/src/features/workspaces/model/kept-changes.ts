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
  restoring: boolean;
  /** The core's code for a restore it refused, such as `retired_changes_missing`. */
  failure: string | null;
  dismiss: () => void;
}>((set) => ({
  restore: null,
  workspaceId: null,
  restoring: false,
  failure: null,
  dismiss: () => set({ restore: null, workspaceId: null, failure: null }),
}));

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
    useKeptChanges.setState({ restore: null, workspaceId: null, restoring: false });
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
