import {
  type CutOffUndoSave,
  listCutOffUndoSaves,
  recordRevertedRepositoryLayoutMoves,
} from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import { type EffectBackupRestore, restoreEffectBackup } from "./effect-backup.js";
import { type EffectBackupKind, readManifest } from "./effect-backup-manifest.js";
import { holdEffect } from "./held-effect-debt.js";
import { withCutOffUndoSaves } from "./held-saves.js";

/** A finished effect that the owner undid. */
export interface UndoneEffect extends EffectBackupRestore {
  /** Whether Lervo holds the effect until `lervo repository release`. */
  ownerHold: boolean;
  /** The saves a cut-off undo still holds, which stay where they are. */
  heldSaves: CutOffUndoSave[];
}

/**
 * Undoes a finished effect for the owner (ADR-0561): puts the backed-up paths back, then keeps what
 * the owner undid from being done again. A restored layout move stays in place while the document's
 * bytes stay; a restored provider hook merge waits until `lervo repository release`. A caller that
 * undoes one kind of effect names it as `only`, and any other backup is refused before a write.
 */
export async function undoEffectForOwner(input: {
  repositoryRoot: string;
  backupId: string;
  only?: EffectBackupKind;
}): Promise<UndoneEffect> {
  const { repositoryRoot, backupId, only } = input;
  if (only !== undefined && (await readManifest(repositoryRoot, backupId)).effect !== only)
    throw new CommandFailure(
      "backup_effect_mismatch",
      `Backup ${backupId} holds another effect, so nothing was restored.`,
    );
  const restored = await restoreEffectBackup({ repositoryRoot, backupId }).catch(
    async (error: unknown) => {
      throw await withCutOffUndoSaves(repositoryRoot, error);
    },
  );
  if (restored.layoutMoves.length > 0)
    await recordRevertedRepositoryLayoutMoves({
      repositoryRoot,
      moves: restored.layoutMoves.map((move) => ({ ...move, commit: restored.backupId })),
      now: new Date(),
    });
  const ownerHold = restored.effect === "terminal_integration";
  if (ownerHold)
    await holdEffect({
      repositoryRoot,
      effect: "upgrade_terminal_integration",
      subject: restored.backupId,
      reasonCode: "owner_restored",
    });
  return { ...restored, ownerHold, heldSaves: await listCutOffUndoSaves(repositoryRoot) };
}
