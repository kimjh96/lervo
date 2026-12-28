import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import type { EffectApply, PlannedWrites } from "@lervo/repository-knowledge";
import { repositoryReleaseCommand } from "@lervo/repository-registry";
import {
  applyCommittedKnowledgeEffect,
  knowledgeStoreViewOf,
  readRepositoryHold,
  type KnowledgeEffectNotice,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import {
  compactEffectBackups,
  deleteReleasedBackups,
  effectBackupKeptUntil,
  effectBackupUndoCommand,
  releaseEffectBackup,
  sealEffectBackup,
  takeEffectBackup,
  type BackedUpLayoutMove,
  type UncompactedBackup,
  type UndeletedBackup,
} from "./effect-backup.js";
import {
  endBackupWithoutWrites,
  undoFailedEffect,
  withBackupOutcome,
} from "./effect-backup-undo.js";

/**
 * Where a command-run effect left its change. `working_tree`: in the checkout, for whoever ran the
 * command to commit, with the backup that undoes it. `store_view`: in a knowledge store view,
 * whose harvest carries it (ADR-0687). `rebuildable`: only generated files Git ignores changed, so
 * there is nothing to commit and no undo is kept (ADR-0933).
 */
export type WorkingTreeEffect =
  | ({
      status: "working_tree";
      changedPaths: string[];
      backupId: string;
      keptUntil: string;
    } & BackupUpkeepFailures)
  | ({ status: "rebuildable"; changedPaths: string[] } & BackupUpkeepFailures)
  | { status: "store_view" };

/** What the backups still take on disk because freeing it failed; absent when nothing failed. */
interface BackupUpkeepFailures {
  /** Backups that still take their full size, because shrinking them failed (ADR-0916). */
  uncompactedBackups?: UncompactedBackup[];
  /** Released backups whose folder is still on disk, because deleting it failed (ADR-0933). */
  undeletedBackups?: UndeletedBackup[];
}

/**
 * How long an effect's backup stays. `announced`: for the retention window, because the notice
 * names its undo. `until_applied`: only while the effect runs, to put a failed one back.
 */
export type EffectBackupStay = "announced" | "until_applied";

/** The owner holds the repository; a command applies nothing either (ADR-0561). */
export async function assertNoOwnerHold(repositoryRoot: string, planId: string): Promise<void> {
  if ((await readRepositoryHold(repositoryRoot)) !== null)
    throw new CommandFailure(
      "repository_owner_hold",
      `Plan ${planId} was not applied, because the owner holds this repository; ${repositoryReleaseCommand(repositoryRoot)} ends the hold.`,
      { planId },
    );
}

/** The paths a file backup can hold: files and absent paths, never a directory. */
async function backupFiles(
  repositoryRoot: string,
  writes: PlannedWrites,
): Promise<Map<string, string | null>> {
  const files = new Map<string, string | null>();
  for (const [path, written] of writes) {
    const absolute = resolve(repositoryRoot, path);
    const found = await lstat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (found === null || !found.isDirectory()) files.set(absolute, written);
  }
  return files;
}

/**
 * ADR-0708 for an effect a person or agent runs: Lervo commits nothing on its own. The effect's
 * paths are backed up first (ADR-0561 step two), the effect applies in the working tree, and the
 * change stays there for whoever ran the command to commit. The backup holds every path's exact
 * bytes, uncommitted edits included, so `lervo state restore <backup-id>` undoes the effect
 * without Git. An apply that throws with its writes in place is undone from it, path by path: only
 * what the effect planned to write is replaced, so a save made meanwhile stays and the error names
 * it. One that throws with none in place undoes nothing, and its backup is deleted unless a save
 * left a file's earlier content only there. The owner's hold is read right before the first write.
 * In a knowledge store view the effect applies as it always has, without a commit, for harvest to
 * carry.
 */
export async function applyWorkingTreeEffect<T>(input: {
  repositoryRoot: string;
  /** What the effect leaves at every path it changes. */
  writes: PlannedWrites;
  notice: Omit<KnowledgeEffectNotice, "crossCheck"> & { crossCheck?: string };
  /** The document moves of a layout effect, which a restore of its backup records as reverted. */
  layoutMoves?: readonly BackedUpLayoutMove[];
  /** `announced` when absent. */
  backupStay?: EffectBackupStay;
  apply: EffectApply<T>;
}): Promise<{ receipt: T; effect: WorkingTreeEffect; undo: string | null }> {
  const { repositoryRoot, notice } = input;
  await assertNoOwnerHold(repositoryRoot, notice.planId);
  if ((await knowledgeStoreViewOf(repositoryRoot)) !== null) {
    const { receipt } = await applyCommittedKnowledgeEffect({
      repositoryRoot,
      writes: input.writes,
      notice: { ...notice, crossCheck: notice.crossCheck ?? "store view" },
      apply: input.apply,
    });
    return { receipt, effect: { status: "store_view" }, undo: null };
  }
  const now = new Date();
  const writes = await backupFiles(repositoryRoot, input.writes);
  const backup = await takeEffectBackup({
    repositoryRoot,
    effect: "working_tree_effect",
    reason: `${notice.effect} plan ${notice.planId}: ${notice.reason}`,
    files: [...writes.keys()],
    writes,
    ...(input.layoutMoves === undefined ? {} : { layoutMoves: input.layoutMoves }),
    now,
  });
  let receipt: T;
  let writesKept = false;
  try {
    receipt = await input.apply(() => {
      writesKept = true;
    });
  } catch (error) {
    if (!writesKept) throw await endBackupWithoutWrites(repositoryRoot, backup, error);
    // An undo that fails too keeps both causes, so the effect's own error is never hidden.
    const outcome = await undoFailedEffect(repositoryRoot, backup).catch((undoError: unknown) => {
      throw new AggregateError(
        [error, undoError],
        `The effect failed and its backup ${backup.backupId} could not be restored.`,
      );
    });
    throw withBackupOutcome(error, outcome);
  }
  await sealEffectBackup(repositoryRoot, backup);
  // The effect is applied and its undo works, so a backup that cannot shrink is only reported.
  // Older backups may shrink against this one's copies, so it is released only after the pass.
  const uncompacted = await compactEffectBackups(repositoryRoot);
  const changedPaths = [...input.writes.keys()].sort();
  const released =
    input.backupStay === "until_applied" &&
    (await releaseEffectBackup(repositoryRoot, backup.backupId));
  const undeleted = await deleteReleasedBackups(repositoryRoot);
  const kept = released
    ? uncompacted.filter(({ backupId }) => backupId !== backup.backupId)
    : uncompacted;
  const failures: BackupUpkeepFailures = {
    ...(kept.length === 0 ? {} : { uncompactedBackups: kept }),
    ...(undeleted.length === 0 ? {} : { undeletedBackups: undeleted }),
  };
  if (released)
    return { receipt, effect: { status: "rebuildable", changedPaths, ...failures }, undo: null };
  return {
    receipt,
    effect: {
      status: "working_tree",
      changedPaths,
      backupId: backup.backupId,
      keptUntil: effectBackupKeptUntil(now),
      ...failures,
    },
    undo: effectBackupUndoCommand(backup.backupId, repositoryRoot),
  };
}

/** What the notice says when the backups still take space that Lervo tried to free. */
function upkeepFailureLines(effect: BackupUpkeepFailures): string[] {
  const lines: string[] = [];
  const add = (
    failures: ReadonlyArray<{ backupId: string | null; code: string }>,
    say: (count: number | null, codes: string) => string,
  ): void => {
    if (failures.length === 0) return;
    // A pass that looked at no backup knows no count.
    const count = failures.some(({ backupId }) => backupId === null) ? null : failures.length;
    lines.push(say(count, [...new Set(failures.map(({ code }) => code))].join(", ")));
  };
  add(
    effect.uncompactedBackups ?? [],
    (count, codes) =>
      `Lervo could not shrink ${count === null ? "the older backups" : `${count} backup(s)`} (${codes}). They still work, and the next effect tries again.`,
  );
  add(
    effect.undeletedBackups ?? [],
    (count, codes) =>
      `Lervo could not delete ${count === null ? "the backups" : `${count} backup(s)`} it no longer needs (${codes}). They still take disk space, and the next effect tries again.`,
  );
  return lines;
}

/** The after-the-fact notice of a command-run effect: where its change is and its undo. */
export function workingTreeEffectLine(effect: WorkingTreeEffect, undo: string | null): string {
  if (effect.status === "store_view")
    return "Applied in the knowledge store view; harvest carries the change.";
  const failures = upkeepFailureLines(effect);
  if (effect.status === "rebuildable")
    return [
      `Rebuilt ${effect.changedPaths.length} generated files that Git ignores. There is nothing to commit${effect.undeletedBackups === undefined ? ", and no copy is kept" : ""}.`,
      ...failures,
    ].join("\n");
  return [
    `Left ${effect.changedPaths.length} changed paths in the working tree for you to commit.`,
    `Undo: ${undo} (kept until ${effect.keptUntil})`,
    ...failures,
  ].join("\n");
}
