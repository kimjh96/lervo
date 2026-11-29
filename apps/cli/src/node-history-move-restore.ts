import { readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { localProcessAlive } from "@lervo/project-storage";

import { failNodeFleetApply } from "./node-fleet-apply-contract.js";
import { stagingDirectory } from "./node-history-move-copy.js";
import {
  removeStoreMoveMarker,
  restoreQuarantinedEntries,
  setCarriedEntriesAside,
  storeMoveMarker,
  type TargetQuarantine,
} from "./node-history-move-layout.js";

export interface NodeHistoryMoveRestoreReceipt {
  schemaVersion: 1;
  operation: "node_history_move_restore";
  /** `none`: no marker; `moved`: a finished move's source writes again; `source`/`target`: an interrupted move's side was undone. */
  restored: "none" | "moved" | "source" | "target";
  moveId: string | null;
}

async function findQuarantine(root: string, moveId: string): Promise<TargetQuarantine | null> {
  const quarantine = resolve(resolveProjectPaths(root).lervoRoot, "quarantine");
  const names = await readdir(quarantine).catch(() => [] as string[]);
  const name = names.find((entry) => entry.endsWith(`-${moveId}`));
  if (name === undefined) return null;
  const directory = resolve(quarantine, name);
  const record = JSON.parse(await readFile(resolve(directory, "quarantine.json"), "utf8")) as {
    moveId?: unknown;
    entries?: unknown;
  };
  if (
    record.moveId !== moveId ||
    !Array.isArray(record.entries) ||
    record.entries.some((entry) => typeof entry !== "string" || entry.includes("/"))
  )
    throw new Error("The quarantine record is invalid.");
  return { directory, entries: record.entries as string[] };
}

/**
 * ADR-0679: the operator's undo. A moved marker is removed, so the old checkout accepts writes
 * again; its history then diverges from the checkout the Node moved to. A moving marker is undone
 * only when the process that wrote it no longer runs: a source is released, and a target gets its
 * quarantined store back, with whatever was carried kept beside it.
 */
export async function restoreNodeHistoryMove(root: string): Promise<NodeHistoryMoveRestoreReceipt> {
  const marker = storeMoveMarker(root);
  const receipt = (restored: NodeHistoryMoveRestoreReceipt["restored"], moveId: string | null) =>
    ({ schemaVersion: 1, operation: "node_history_move_restore", restored, moveId }) as const;
  if (marker === null) return receipt("none", null);
  if (marker === "unreadable")
    failNodeFleetApply(
      "node_history_move_marker_unreadable",
      "The history move marker in this checkout cannot be read; inspect `.lervo/data/store-move.json`.",
    );
  if (marker.state === "moved") {
    await removeStoreMoveMarker(root);
    return receipt("moved", marker.moveId);
  }
  if (localProcessAlive(marker.mover) !== false)
    failNodeFleetApply(
      "node_history_move_in_progress",
      "The history move that holds this checkout may still be running, so it is not undone.",
    );
  if (marker.role === "target") {
    const quarantine = await findQuarantine(root, marker.moveId);
    if (quarantine === null) await rm(stagingDirectory(root), { recursive: true, force: true });
    else {
      await setCarriedEntriesAside(root, quarantine, "keep");
      await restoreQuarantinedEntries(root, quarantine);
    }
  }
  await removeStoreMoveMarker(root);
  return receipt(marker.role, marker.moveId);
}
