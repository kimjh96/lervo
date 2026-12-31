// The private record of the base branch's moves (ADR-0704): why it stays, its last rewrite, and a
// move that began. This module only keeps it; the alignment decides what it says.
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

export const LOCAL_BASE_RECORD_PATH = ".lervo/state/knowledge/local-base.json";

/** Why the base branch stays where it is. */
export type LocalBaseHoldReason =
  | "other_commits"
  | "replay_conflict"
  | "local_changes"
  /** Fetching the remote base failed, so the remote copy may be stale and the branch stays. */
  | "fetch_failed";

export interface LocalBaseHold {
  reason: LocalBaseHoldReason;
  head: string;
  since: string;
}

/** The last move that rewrote the branch, which `git reset --keep <from>` undoes. */
export interface LocalBaseMove {
  from: string;
  to: string;
  replayed: number;
  at: string;
}

/** Why a move that was cut could not be ended yet. */
export type LocalBaseMoveObstacle =
  /** A file of the move holds something that Git did not write there. */
  | "edited"
  /** The commit it was going to is gone. */
  | "target_missing"
  /** The one file that differs is too large to tell whether Git was cut in it. */
  | "file_too_large";

/** A move that began and gave no answer, so Git may have written some of its files. */
export interface LocalBaseBegunMove {
  from: string;
  to: string;
  replayed: number;
  rewritten: boolean;
  at: string;
  /** What stopped the last try to end it. */
  obstacle?: LocalBaseMoveObstacle;
}

/** The private record attention reads: the current hold, the last rewrite, and its acknowledgement. */
export interface LocalBaseRecord {
  localBase?: LocalBaseHold;
  localBaseMove?: LocalBaseMove;
  /** The `to` of the last move the owner acknowledged, which ends its notice. */
  acknowledgedMove?: string;
  /** Written before Git writes the first file, so a move that was cut can be ended (ADR-1158). */
  begunMove?: LocalBaseBegunMove;
}

const HOLD_REASONS: readonly LocalBaseHoldReason[] = [
  "other_commits",
  "replay_conflict",
  "local_changes",
  "fetch_failed",
];
const MOVE_OBSTACLES: readonly LocalBaseMoveObstacle[] = [
  "edited",
  "target_missing",
  "file_too_large",
];
const COMMIT = /^[0-9a-f]{40,64}$/u;

/** The private record, or an empty one when it is absent or unreadable. */
export async function readLocalBaseRecord(root: string): Promise<LocalBaseRecord> {
  const file = await readPrivateJsonFile(resolve(root, LOCAL_BASE_RECORD_PATH), 4_096).catch(
    () => null,
  );
  if (file?.status !== "read") return {};
  const value = file.value as Partial<LocalBaseRecord & { schemaVersion: number }> | null;
  if (value?.schemaVersion !== 1) return {};
  const hold = value.localBase;
  const move = value.localBaseMove;
  const begun = value.begunMove;
  return {
    ...(hold !== undefined &&
    HOLD_REASONS.includes(hold.reason) &&
    COMMIT.test(hold.head) &&
    typeof hold.since === "string"
      ? { localBase: hold }
      : {}),
    ...(move !== undefined &&
    COMMIT.test(move.from) &&
    COMMIT.test(move.to) &&
    Number.isInteger(move.replayed) &&
    typeof move.at === "string"
      ? { localBaseMove: move }
      : {}),
    ...(typeof value.acknowledgedMove === "string" && COMMIT.test(value.acknowledgedMove)
      ? { acknowledgedMove: value.acknowledgedMove }
      : {}),
    ...(begun !== undefined &&
    COMMIT.test(begun.from) &&
    COMMIT.test(begun.to) &&
    Number.isInteger(begun.replayed) &&
    typeof begun.rewritten === "boolean" &&
    Number.isFinite(Date.parse(begun.at)) &&
    (begun.obstacle === undefined || MOVE_OBSTACLES.includes(begun.obstacle))
      ? { begunMove: begun }
      : {}),
  };
}

export async function writeLocalBaseRecord(root: string, record: LocalBaseRecord): Promise<void> {
  await writePrivateJsonFile(resolve(root, LOCAL_BASE_RECORD_PATH), {
    schemaVersion: 1,
    ...record,
  });
}

/** `lervo knowledge convergence owner acknowledge`: ends the notice of the last rewriting move. */
export async function acknowledgeLocalBaseMove(root: string): Promise<LocalBaseRecord> {
  const previous = await readLocalBaseRecord(root);
  if (previous.localBaseMove === undefined) return previous;
  const record = { ...previous, acknowledgedMove: previous.localBaseMove.to };
  await writeLocalBaseRecord(root, record);
  return record;
}
