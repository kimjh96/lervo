// Bringing back the changes a removal kept. Only the notice that offers it uses this, so the start
// screen loads without it (ADE performance, "Size").
import { type ApplicationCommands, type ListCache, RequestFailure } from "../../../ports";
import { reloadWorkspaces } from "./controller";
import { useKeptChanges } from "./kept-changes";
import { useWorkspaceStore } from "./store";

/**
 * The refusals no retry can change: the kept copy is gone, or the workspace was never removed.
 * After one, the notice offers only Dismiss, since Restore and the restore command cannot work
 * (Lervo ADE craft rules, 13); after any other, Restore stays as the retry.
 */
const FINAL_RESTORE_FAILURES: ReadonlySet<string> = new Set([
  "retired_changes_missing",
  "workspace_not_retired",
]);

/** The code of a restore that failed in the app itself, so no core or port names one. */
const RESTORE_FAILED = "workspace_restore_failed";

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
    // The changes are back by now. A reload that fails keeps its code in `listFailure`, which the
    // sidebar shows over the lists, so it is not the restore's failure.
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
          : RESTORE_FAILED;
    useKeptChanges.setState({ restoring: false, failure: code });
  }
}
