import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  fullCycleAdmissionDirectory,
  fullCycleRepositoryHash,
  type FullCycleAdmissionPriority,
} from "./full-cycle-admission.js";
import {
  HOLDER,
  rowAlive,
  WAITER_STALE_MILLISECONDS,
  WAITERS,
} from "./full-cycle-admission-queue.js";
import { database, DATABASE_NAME, type FullCycleStep } from "./full-cycle-admission-store.js";
import { FULL_CYCLE_HOLD_BOUND_MILLISECONDS } from "./full-cycle-hold-bound.js";
import { PRIORITY_ADVANCE_MILLISECONDS } from "./full-cycle-admission-wait.js";
import { sqliteRow, sqliteRows } from "./sqlite-row.js";

/** Who holds the host's one full-cycle admission. Times are epoch milliseconds. */
export interface FullCycleSlotHolder {
  /** The holder's root among the roots the reader named; null when it is none of them. */
  repositoryRoot: string | null;
  repositoryHash: string;
  heldSince: number;
  /** The step the holder recorded last; null when it recorded none or is in none it names. */
  step: FullCycleStep | null;
}

/**
 * - `free`: nothing holds the admission, or this host never used it.
 * - `held`: a live holder holds it.
 * - `unreadable`: the admission database could not be reached or read, so the holder is unknown.
 */
export type FullCycleSlotReading =
  | { status: "free" }
  | {
      status: "held";
      holder: FullCycleSlotHolder;
      /** Live waiters, and when the first of them started to wait. */
      waiting: number;
      waitingSince: number | null;
      /**
       * ADR-0982: something waits though a cycle's hold has reached its bound, so the cycle is in
       * work that has to end first. An upgrade has no such bound.
       */
      pastBound: boolean;
    }
  | { status: "unreadable"; code: string };

/** The step an upgrade's admission records for itself (ADR-0960). */
const UPGRADE_STEP: FullCycleAdmissionPriority = "upgrade";

/** An upgrade registers its turn a year back; this is when it really started to wait. */
function waitStart(since: number, now: number): number {
  return since < now - PRIORITY_ADVANCE_MILLISECONDS / 2
    ? since + PRIORITY_ADVANCE_MILLISECONDS
    : since;
}

/** Only a database that is not there says nobody used it; one out of reach throws. */
async function admissionWasUsed(directory: string): Promise<boolean> {
  try {
    await lstat(resolve(directory, DATABASE_NAME));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * ADR-0960: who holds the host's full-cycle admission, what it does, and who waits. It takes no
 * turn and asks no holder to yield, and it creates nothing on a host that never used admission.
 */
export async function readFullCycleSlot(input: {
  /** The repositories the reader can name; the database holds only their hashes. */
  repositoryRoots: readonly string[];
  now: number;
  directory?: string;
}): Promise<FullCycleSlotReading> {
  const directory = fullCycleAdmissionDirectory(input.directory);
  try {
    if (!(await admissionWasUsed(directory))) return { status: "free" };
    const db = await database(directory);
    try {
      const holder = sqliteRow(db.prepare(HOLDER).get());
      if (
        holder === undefined ||
        Number(holder.expires_at) <= input.now ||
        !(await rowAlive(holder))
      )
        return { status: "free" };
      const step = sqliteRow(
        db.prepare("SELECT step, since FROM holder_step WHERE nonce=?").get(String(holder.nonce)),
      );
      const waits: number[] = [];
      for (const row of sqliteRows(
        db
          .prepare(`${WAITERS} WHERE p.presence IS NOT NULL OR w.heartbeat>=?`)
          .all(input.now - WAITER_STALE_MILLISECONDS),
      ))
        if (await rowAlive(row)) waits.push(waitStart(Number(row.since), input.now));
      const repositoryHash = String(holder.repository_hash);
      const heldSince = Number(holder.acquired_at);
      return {
        status: "held",
        holder: {
          repositoryRoot:
            input.repositoryRoots.find(
              (root) => fullCycleRepositoryHash(root) === repositoryHash,
            ) ?? null,
          repositoryHash,
          heldSince,
          step: step === undefined ? null : { name: String(step.step), since: Number(step.since) },
        },
        waiting: waits.length,
        waitingSince: waits.length === 0 ? null : Math.min(...waits),
        pastBound:
          waits.length > 0 &&
          step?.step !== UPGRADE_STEP &&
          input.now - heldSince >= FULL_CYCLE_HOLD_BOUND_MILLISECONDS,
      };
    } finally {
      db.close();
    }
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return {
      status: "unreadable",
      code: typeof code === "string" ? code : "full_cycle_slot_unreadable",
    };
  }
}
