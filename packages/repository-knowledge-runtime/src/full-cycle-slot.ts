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
import { ANSWER_MILLISECONDS } from "./full-cycle-admission-silence.js";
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

/** ADR-1179: a live waiter that did not ask for the slot when it last came free. */
export interface SilentFullCycleWaiter {
  /** As the holder's: null when it is none of the roots the reader named. */
  repositoryRoot: string | null;
  pid: number;
  lastAskedAt: number;
}

/**
 * - `free`: nothing holds the admission and nobody waits for it, or this host never used it.
 * - `untaken`: nothing holds it though somebody waits: for a moment as it passes on, or for as long
 *   as the waiters do not ask for it (ADR-1179).
 * - `held`: a live holder holds it.
 * - `unreadable`: the admission database could not be reached or read, so the holder is unknown.
 */
export type FullCycleSlotReading =
  | { status: "free" }
  | {
      status: "untaken";
      /** Null when neither the last holder nor a waiter recorded it, so who is silent is unknown. */
      freeSince: number | null;
      waiting: number;
      waitingSince: number;
      silent: SilentFullCycleWaiter[];
    }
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
      silent: SilentFullCycleWaiter[];
    }
  | { status: "unreadable"; code: string };

/** The step an upgrade's admission records for itself (ADR-0960). */
const UPGRADE_STEP: FullCycleAdmissionPriority = "upgrade";

/**
 * Before when a live waiter must have asked last to be silent; null when nobody can be called so.
 * Every waiter asks when the slot comes free, and once in each time to answer while it stays free.
 * Right after a change its wake may still be on its way.
 */
function silentBefore(slot: { held: boolean; since: number | null }, now: number): number | null {
  if (slot.since === null || now - slot.since < ANSWER_MILLISECONDS) return null;
  const twice = 2 * ANSWER_MILLISECONDS;
  return slot.held ? slot.since - twice : Math.max(slot.since, now - twice);
}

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
      const held =
        holder !== undefined && Number(holder.expires_at) > input.now && (await rowAlive(holder));
      const rootOf = (hash: string) =>
        input.repositoryRoots.find((root) => fullCycleRepositoryHash(root) === hash) ?? null;
      const waits: number[] = [];
      const silent: SilentFullCycleWaiter[] = [];
      const free = sqliteRow(db.prepare("SELECT since FROM slot_free WHERE slot=1").get());
      const freeSince = free === undefined ? null : Number(free.since);
      const since = held ? Number(holder.acquired_at) : freeSince;
      const askedBy = silentBefore({ held, since }, input.now);
      for (const row of sqliteRows(
        db
          .prepare(`${WAITERS} WHERE p.presence IS NOT NULL OR w.heartbeat>=? ORDER BY w.since`)
          .all(input.now - WAITER_STALE_MILLISECONDS),
      )) {
        if (!(await rowAlive(row))) continue;
        waits.push(waitStart(Number(row.since), input.now));
        const lastAskedAt = Number(row.heartbeat);
        if (askedBy !== null && lastAskedAt < askedBy)
          silent.push({
            repositoryRoot: rootOf(String(row.repository_hash)),
            pid: Number(row.owner_pid),
            lastAskedAt,
          });
      }
      if (!held)
        return waits.length === 0
          ? { status: "free" }
          : {
              status: "untaken",
              freeSince,
              waiting: waits.length,
              waitingSince: Math.min(...waits),
              silent,
            };
      const step = sqliteRow(
        db.prepare("SELECT step, since FROM holder_step WHERE nonce=?").get(String(holder.nonce)),
      );
      const repositoryHash = String(holder.repository_hash);
      const heldSince = Number(holder.acquired_at);
      return {
        status: "held",
        holder: {
          repositoryRoot: rootOf(repositoryHash),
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
        silent,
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
