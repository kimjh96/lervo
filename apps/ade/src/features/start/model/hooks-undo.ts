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
 * What a refused undo means for the person: the files changed since Lervo wrote them, an earlier
 * undo already finished, the backup cannot be used, or another try can succeed. Only the last
 * offers Undo again (Lervo ADE craft rules, 13).
 */
export type HooksUndoRefusal = "conflict" | "finished" | "impossible" | "retryable";

const FINAL_REFUSALS: ReadonlyMap<string, HooksUndoRefusal> = new Map([
  ["restore_conflict", "conflict"],
  ["backup_already_restored", "finished"],
  ["backup_missing", "impossible"],
  ["backup_damaged", "impossible"],
  ["backup_invalid", "impossible"],
  ["backup_effect_mismatch", "impossible"],
]);

/** What the core's refusal with `code` means. */
export function hooksUndoRefusal(code: string): HooksUndoRefusal {
  return FINAL_REFUSALS.get(code) ?? "retryable";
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
