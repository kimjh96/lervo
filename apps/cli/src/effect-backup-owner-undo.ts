import {
  type CutOffUndoSave,
  listCutOffUndoSaves,
  recordRevertedRepositoryLayoutMoves,
} from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import { type EffectBackupRestore, restoreEffectBackup } from "./effect-backup.js";
import {
  type BackupManifest,
  type EffectBackupKind,
  readManifest,
} from "./effect-backup-manifest.js";
import { holdEffect } from "./held-effect-debt.js";
import { withCutOffUndoSaves } from "./held-saves.js";

/** The refusal of a backup that holds another kind of effect than the caller undoes. */
const BACKUP_EFFECT_MISMATCH = {
  code: "backup_effect_mismatch",
  message: (backupId: string) =>
    `Backup ${backupId} holds another effect, so nothing was restored.`,
} as const;

/** A finished effect that the owner undid. */
export interface UndoneEffect extends EffectBackupRestore {
  /** Whether Lervo holds the effect until `lervo repository release`. */
  ownerHold: boolean;
  /** The saves a cut-off undo still holds, which stay where they are. */
  heldSaves: CutOffUndoSave[];
}

/**
 * Undoes a finished effect for the owner (ADR-0561): keeps what the owner undoes from being done
 * again, then puts the backed-up paths back. In this order an undo that is cut off never leaves the
 * paths back without the record that keeps them so. A restored layout move stays in place while the
 * document's bytes stay; a restored provider hook merge waits until `lervo repository release`. A
 * caller that undoes one kind of effect names it as `only`, and any other backup is refused before
 * a write.
 */
export async function undoEffectForOwner(input: {
  repositoryRoot: string;
  backupId: string;
  only?: EffectBackupKind;
}): Promise<UndoneEffect> {
  const { repositoryRoot, backupId, only } = input;
  if (only !== undefined && (await readManifest(repositoryRoot, backupId)).effect !== only)
    throw new CommandFailure(BACKUP_EFFECT_MISMATCH.code, BACKUP_EFFECT_MISMATCH.message(backupId));
  const restored = await restoreEffectBackup({
    repositoryRoot,
    backupId,
    beforeWrites: (manifest) => keepUndone(repositoryRoot, manifest),
  }).catch(async (error: unknown) => {
    throw await withCutOffUndoSaves(repositoryRoot, error);
  });
  return {
    ...restored,
    ownerHold: ownerHolds(restored.effect),
    heldSaves: await listCutOffUndoSaves(repositoryRoot),
  };
}

/** Whether undoing an effect of this kind holds it until the owner releases it. */
const ownerHolds = (effect: EffectBackupKind): boolean => effect === "terminal_integration";

/** Records that the owner undoes this effect, so Lervo does not do it again. */
async function keepUndone(repositoryRoot: string, manifest: BackupManifest): Promise<void> {
  const { backupId, effect, layoutMoves = [] } = manifest;
  if (layoutMoves.length > 0)
    await recordRevertedRepositoryLayoutMoves({
      repositoryRoot,
      moves: layoutMoves.map((move) => ({ ...move, commit: backupId })),
      now: new Date(),
    });
  if (ownerHolds(effect))
    await holdEffect({
      repositoryRoot,
      effect: "upgrade_terminal_integration",
      subject: backupId,
      reasonCode: "owner_restored",
    });
}
