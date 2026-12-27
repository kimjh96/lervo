import { create } from "zustand";

import { type ApplicationCommands, failureCode, RequestFailure } from "../../../ports";
import { type AddedHooks, useAddedHooks } from "../../projects/model";

/** Where undoing an added project's hooks stands. */
interface HooksUndo {
  readonly undoing: boolean;
  /** After an undo: the command that lets Lervo add the hooks again. */
  readonly ownerRelease: string | null;
  /** The code of an undo that was refused. */
  readonly failure: string | null;
}

const NOT_UNDONE: HooksUndo = { undoing: false, ownerRelease: null, failure: null };

/** The last undo and the added project it is for, so it never speaks for another one. */
const useLastUndo = create<{ of: AddedHooks | null; undo: HooksUndo }>(() => ({
  of: null,
  undo: NOT_UNDONE,
}));

const undoIn = (last: ReturnType<typeof useLastUndo.getState>, added: AddedHooks | null) =>
  last.of === added ? last.undo : NOT_UNDONE;

/** Where undoing the hooks of `added` stands. */
export function useHooksUndo(added: AddedHooks | null): HooksUndo {
  return useLastUndo((last) => undoIn(last, added));
}

/**
 * The refusals no retry can change: the files are no longer as Lervo left them, or the backup
 * cannot be used. After one, the notice offers only Dismiss (Lervo ADE craft rules, 13).
 */
const FINAL_UNDO_FAILURES: ReadonlySet<string> = new Set([
  "restore_conflict",
  "backup_missing",
  "backup_damaged",
  "backup_invalid",
  "backup_effect_mismatch",
]);

/** Whether pressing Undo again can succeed after the core refused with `code`. */
export function hooksUndoRetryable(code: string): boolean {
  return !FINAL_UNDO_FAILURES.has(code);
}

/**
 * Puts the added project's hook files back as they were before it was added (ADR-0561), and
 * answers where that ended. The undo is kept for that project alone, so an answer that comes after
 * another project was added changes nothing the person sees.
 */
export async function undoAddedHooks(commands: ApplicationCommands): Promise<HooksUndo> {
  const { added } = useAddedHooks.getState();
  const now = undoIn(useLastUndo.getState(), added);
  if (added === null || now.undoing || added.hooks.status !== "installed") return now;
  const { backupId } = added.hooks;
  if (backupId === null) return now;
  useLastUndo.setState({ of: added, undo: { ...NOT_UNDONE, undoing: true } });
  let undo: HooksUndo;
  try {
    const { ownerRelease } = await commands.run("project.hooks.undo", {
      projectId: added.projectId,
      backupId,
    });
    undo = { ...NOT_UNDONE, ownerRelease };
  } catch (failure) {
    const core = failure instanceof RequestFailure ? failure.parameters.coreCode : undefined;
    undo = { ...NOT_UNDONE, failure: typeof core === "string" ? core : failureCode(failure) };
  }
  // Another project's undo may have started since; this answer is not its own.
  if (useLastUndo.getState().of === added) useLastUndo.setState({ undo });
  return undo;
}
