import { lstatSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { EventStoreError } from "./errors.js";
import type { LocalProcessIdentity } from "./process-identity.js";

/** ADR-0678: the file a history move writes beside an event database it holds or carried away. */
export const STORE_MOVE_MARKER_NAME = "store-move.json";

const MAXIMUM_MARKER_BYTES = 16_384;

/**
 * `moving`: a history move holds this store, as its `source` or its `target`, until it ends.
 * `moved`: the store's history was carried to `toRoot`, whose head then was `head`.
 */
export type StoreMoveMarker =
  | {
      schemaVersion: 1;
      state: "moving";
      role: "source" | "target";
      moveId: string;
      startedAt: string;
      mover: LocalProcessIdentity;
    }
  | {
      schemaVersion: 1;
      state: "moved";
      moveId: string;
      movedAt: string;
      toRoot: string;
      head: { seq: number; eventHash: string };
    };

export function storeMoveMarkerPath(databasePath: string): string {
  return resolve(dirname(databasePath), STORE_MOVE_MARKER_NAME);
}

/**
 * The marker beside a database, null when there is none. A marker that cannot be read is reported
 * as an unknown `moving` state by the write gate, never as absent.
 */
export function readStoreMoveMarker(databasePath: string): StoreMoveMarker | "unreadable" | null {
  const path = storeMoveMarkerPath(databasePath);
  let stat;
  try {
    stat = lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return "unreadable";
  }
  if (stat === undefined) return null;
  if (!stat.isFile() || stat.size > MAXIMUM_MARKER_BYTES) return "unreadable";
  try {
    const marker = JSON.parse(readFileSync(path, "utf8")) as Partial<StoreMoveMarker>;
    return marker.schemaVersion === 1 && (marker.state === "moving" || marker.state === "moved")
      ? (marker as StoreMoveMarker)
      : "unreadable";
  } catch {
    return "unreadable";
  }
}

/**
 * Every writer of a project's events (the Node, hooks, and the CLI) opens and commits through
 * this store, so one check here refuses them all while a history move holds the store.
 */
export function assertStoreAcceptsWrites(databasePath: string): void {
  const marker = readStoreMoveMarker(databasePath);
  if (marker === null) return;
  if (marker !== "unreadable" && marker.state === "moved")
    throw new EventStoreError(
      "project_store_moved",
      "This checkout's event history was moved to another checkout of the project, so it accepts no new records. Work in that checkout, or run `lervo repository node move-history restore` here to write here again.",
    );
  throw new EventStoreError(
    "project_store_moving",
    "A Node history move holds this event store, so the write is refused until the move ends.",
  );
}
