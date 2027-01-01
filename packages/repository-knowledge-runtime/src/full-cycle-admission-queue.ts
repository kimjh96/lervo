import type { DatabaseSync } from "node:sqlite";

import { probeProcessPresence, wakeProcessPresence } from "@lervo/project-storage";
import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { database, identifiedFailure, type FullCycleStep } from "./full-cycle-admission-store.js";
import type { WaiterAhead } from "./full-cycle-admission-silence.js";
import { sqliteRow, sqliteRows } from "./sqlite-row.js";

/** Rows with the presence each holder or waiter of this release recorded beside them. */
export const HOLDER =
  "SELECT h.*, p.presence FROM holder h LEFT JOIN admission_presence p ON p.nonce = h.nonce WHERE h.slot = 1";
export const WAITERS =
  "SELECT w.*, p.presence FROM waiters w LEFT JOIN admission_presence p ON p.nonce = w.nonce";

/** A waiter of an earlier release that has not polled for this long has gone. */
export const WAITER_STALE_MILLISECONDS = 30_000;

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * A row's process: its presence when it has one, else its pid (an earlier release). `out_of_reach`
 * lives, but its presence stands in another state directory or namespace, so no wake gets to it from
 * here and its exit is not seen (ADR-1179).
 */
async function rowStanding(row: {
  owner_pid?: unknown;
  presence?: unknown;
}): Promise<"alive" | "out_of_reach" | "gone"> {
  const lives = () => alive(Number(row.owner_pid));
  if (typeof row.presence !== "string") return lives() ? "alive" : "gone";
  const probe = await probeProcessPresence(row.presence);
  if (probe === "unknown") return lives() ? "out_of_reach" : "gone";
  return probe;
}

export async function rowAlive(row: { owner_pid?: unknown; presence?: unknown }): Promise<boolean> {
  return (await rowStanding(row)) !== "gone";
}

/** What an attempt saw, so the waiter knows which signals can end its wait. */
export interface AdmissionAttempt {
  admitted: boolean;
  /** The holder's presence and lease expiry while it holds; null when free. */
  holder: { nonce: string; presence: string | null; expiresAt: number } | null;
  /** The presences of the waiters ahead, the one just ahead last. */
  ahead: readonly string[];
  /** ADR-1179: the holder or a waiter ahead sends no signal to here, which only a retry can observe. */
  outOfReach: boolean;
  /** A holder or waiter of an earlier release is present, which only a retry can observe. */
  legacy: boolean;
  /** ADR-1179: the waiters ahead that an admission went past. */
  passed: readonly WaiterAhead[];
}

/**
 * ADR-0576: an attempt that meets lock contention is an attempt that was not admitted. ADR-0598:
 * one connection serves every attempt of an acquisition. ADR-0602: liveness is probed before the
 * write transaction, which never waits on another process.
 */
export async function tryAcquireOrWait(
  connection: { db: DatabaseSync | null },
  input: Parameters<typeof tryAcquire>[1] & { directory: string },
): Promise<AdmissionAttempt | null> {
  try {
    const db = (connection.db ??= await database(input.directory));
    const holder = sqliteRow(db.prepare(HOLDER).get());
    const holderStanding = holder === undefined ? "gone" : await rowStanding(holder);
    const dead: string[] = [];
    const outOfReach = new Set<string>();
    if (holderStanding === "out_of_reach") outOfReach.add(String(holder!.nonce));
    for (const row of sqliteRows(db.prepare(WAITERS).all())) {
      if (row.nonce === input.nonce || typeof row.presence !== "string") continue;
      const standing = await rowStanding(row);
      if (standing === "gone") dead.push(String(row.nonce));
      if (standing === "out_of_reach") outOfReach.add(String(row.nonce));
    }
    return tryAcquire(db, {
      ...input,
      probedHolder: holder?.nonce ?? null,
      holderLives: holderStanding !== "gone",
      dead,
      outOfReach,
    });
  } catch (error) {
    if (isSqliteLockContention(error)) return null;
    throw identifiedFailure(error);
  }
}

/** One admission as its holder row records it. */
interface Admission {
  repositoryHash: string;
  nonce: string;
  now: number;
  leaseMilliseconds: number;
  /** ADR-0960: a holder that does one thing says so in the write that admits it. */
  step?: string;
}

function insertHolder(db: DatabaseSync, input: Admission): void {
  db.exec("DELETE FROM slot_free");
  db.prepare("INSERT OR REPLACE INTO holder VALUES(1,?,?,?,?,?)").run(
    process.pid,
    input.nonce,
    input.repositoryHash,
    input.now,
    input.now + input.leaseMilliseconds,
  );
  if (input.step !== undefined)
    db.prepare("INSERT OR REPLACE INTO holder_step VALUES(1,?,?,?)").run(
      input.nonce,
      input.step,
      input.now,
    );
}

/**
 * ADR-0960: records what the holder `nonce` does, or with null that it is in no step it names.
 * It runs on the working holder's event loop, so it never waits for the lock: contention throws
 * at once. A holder that was replaced changes nothing.
 */
export async function writeHolderStep(
  directory: string,
  nonce: string,
  step: FullCycleStep | null,
): Promise<void> {
  const db = await database(directory, 0);
  try {
    if (step === null) db.prepare("DELETE FROM holder_step WHERE nonce=?").run(nonce);
    else
      db.prepare(
        "INSERT OR REPLACE INTO holder_step SELECT 1,nonce,?,? FROM holder WHERE slot=1 AND nonce=?",
      ).run(step.name, step.since, nonce);
  } finally {
    db.close();
  }
}

function tryAcquire(
  db: DatabaseSync,
  input: Admission & {
    since: number;
    presence: string | null;
    probedHolder?: unknown;
    holderLives?: boolean;
    dead?: readonly string[];
    outOfReach?: ReadonlySet<string>;
    /** ADR-1179: whether this waiter may take the slot from those ahead; null while it is held. */
    mayTake: (ahead: readonly WaiterAhead[] | null) => boolean;
  },
): AdmissionAttempt {
  db.exec("BEGIN IMMEDIATE");
  try {
    const holder = sqliteRow(db.prepare(HOLDER).get());
    // ADR-0577: an expired lease frees the slot even while its process lives. A holder that
    // changed since it was probed is taken as live; its release or exit signals again.
    const lives =
      holder === undefined
        ? false
        : holder.nonce === input.probedHolder
          ? input.holderLives === true
          : true;
    const held = holder !== undefined && Number(holder.expires_at) > input.now && lives;
    // ADR-0485: waiters take turns in arrival order; a gone waiter forfeits its place. ADR-0602:
    // a waiter with a presence is gone when its presence is; an earlier release's by heartbeat.
    for (const nonce of input.dead ?? [])
      db.prepare("DELETE FROM waiters WHERE nonce=?").run(nonce);
    db.prepare(
      "DELETE FROM waiters WHERE heartbeat<? AND nonce NOT IN (SELECT nonce FROM admission_presence)",
    ).run(input.now - WAITER_STALE_MILLISECONDS);
    // Rows are inserted by position, as earlier releases insert them.
    db.prepare(
      "INSERT INTO waiters VALUES(?,?,?,?,?) ON CONFLICT(nonce) DO UPDATE SET heartbeat=excluded.heartbeat",
    ).run(input.nonce, process.pid, input.repositoryHash, input.since, input.now);
    if (input.presence !== null)
      db.prepare("INSERT OR REPLACE INTO admission_presence VALUES(?,?)").run(
        input.nonce,
        input.presence,
      );
    // Presence rows of holders and waiters that an earlier release removed.
    db.exec(
      "DELETE FROM admission_presence WHERE nonce NOT IN (SELECT nonce FROM waiters UNION SELECT nonce FROM holder)",
    );
    const queue = sqliteRows(db.prepare(`${WAITERS} ORDER BY w.since, w.nonce`).all());
    const position = queue.findIndex((row) => row.nonce === input.nonce);
    const ahead = queue.slice(0, position);
    const waitersAhead = ahead.map((row) => ({
      nonce: String(row.nonce),
      heartbeat: Number(row.heartbeat),
    }));
    const admitted = input.mayTake(held ? null : waitersAhead);
    if (admitted) {
      insertHolder(db, input);
      db.prepare("DELETE FROM waiters WHERE nonce=?").run(input.nonce);
    } else if (held) db.exec("DELETE FROM slot_free");
    // A holder that was killed, or is of an earlier release, does not say when it left.
    else db.prepare("INSERT OR IGNORE INTO slot_free VALUES(1,?)").run(input.now);
    db.exec("COMMIT");
    return {
      admitted,
      holder:
        held && holder !== undefined
          ? {
              nonce: String(holder.nonce),
              presence: typeof holder.presence === "string" ? holder.presence : null,
              expiresAt: Number(holder.expires_at),
            }
          : null,
      ahead: ahead.flatMap((row) => (typeof row.presence === "string" ? [row.presence] : [])),
      outOfReach: [...(held ? [holder!] : []), ...ahead].some(
        (row) => input.outOfReach?.has(String(row.nonce)) === true,
      ),
      // Mixed versions only: a holder or waiter of an earlier release either blocks this waiter
      // without a signal or deletes rows by heartbeat age, so this waiter keeps retrying, which
      // refreshes its heartbeat, until none is left.
      legacy:
        (holder !== undefined && typeof holder.presence !== "string") ||
        queue.some((row) => typeof row.presence !== "string"),
      passed: admitted ? waitersAhead : [],
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * `registeredBefore` limits the answer to upgrades, whose turn is registered a year back.
 * ADR-0602: a waiter counts while its presence answers; an earlier release's while it heartbeats.
 * ADR-1179: one the holder went past counts again once it asks: a cycle that gave way to it before
 * would leave the slot to nobody.
 */
export async function othersWaiting(
  directory: string,
  nonce: string,
  now: number,
  passed: readonly WaiterAhead[],
  registeredBefore = Number.MAX_SAFE_INTEGER,
): Promise<boolean> {
  const db = await database(directory);
  try {
    const rows = sqliteRows(
      db
        .prepare(
          `${WAITERS} WHERE w.nonce<>? AND w.since<? AND (p.presence IS NOT NULL OR w.heartbeat>=?)`,
        )
        .all(nonce, registeredBefore, now - WAITER_STALE_MILLISECONDS),
    );
    const asksNothing = (row: { nonce?: unknown; heartbeat?: unknown }) =>
      passed.some(
        (waiter) => waiter.nonce === row.nonce && waiter.heartbeat === Number(row.heartbeat),
      );
    for (const row of rows) if (!asksNothing(row) && (await rowAlive(row))) return true;
    return false;
  } finally {
    db.close();
  }
}

/**
 * ADR-0660: admits only while no live holder holds and no live waiter waits, and never inserts a
 * waiter row, so a running holder is never asked to yield for it. Liveness is probed first, as
 * for every attempt; a holder or waiter that appeared since counts as occupied. Null when
 * occupied or contended.
 */
export async function admitImmediately(
  input: Admission & { directory: string; presence: string | null },
): Promise<number | null> {
  const { now } = input;
  let db: DatabaseSync | null = null;
  try {
    db = await database(input.directory);
    const holder = sqliteRow(db.prepare(HOLDER).get());
    if (holder !== undefined && Number(holder.expires_at) > now && (await rowAlive(holder)))
      return null;
    const waiters = sqliteRows(db.prepare(WAITERS).all());
    for (const row of waiters)
      if (
        (typeof row.presence === "string" ||
          Number(row.heartbeat) >= now - WAITER_STALE_MILLISECONDS) &&
        (await rowAlive(row))
      )
        return null;
    const seen = new Set(waiters.map((row) => String(row.nonce)));
    db.exec("BEGIN IMMEDIATE");
    try {
      const current = sqliteRow(db.prepare(HOLDER).get());
      const arrived = sqliteRows(db.prepare("SELECT nonce FROM waiters").all()).some(
        (row) => !seen.has(String(row.nonce)),
      );
      if (arrived || (current?.nonce ?? null) !== (holder?.nonce ?? null)) {
        db.exec("ROLLBACK");
        return null;
      }
      insertHolder(db, input);
      if (input.presence !== null)
        db.prepare("INSERT OR REPLACE INTO admission_presence VALUES(?,?)").run(
          input.nonce,
          input.presence,
        );
      db.exec("COMMIT");
      return now;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    if (isSqliteLockContention(error)) return null;
    throw identifiedFailure(error);
  } finally {
    db?.close();
  }
}

/** Gives the slot back, and records since when it is free. A holder that was replaced changes nothing. */
export async function releaseHolder(directory: string, nonce: string, now: number): Promise<void> {
  const db = await database(directory);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      const { changes } = db.prepare("DELETE FROM holder WHERE slot=1 AND nonce=?").run(nonce);
      if (Number(changes) === 1)
        db.prepare("INSERT OR REPLACE INTO slot_free VALUES(1,?)").run(now);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

/** Wakes every waiter's presence, so a release or a departure is seen at once. */
export async function wakeWaiters(directory: string, except: string): Promise<void> {
  const db = await database(directory);
  let tokens: string[];
  try {
    tokens = sqliteRows(
      db.prepare(`${WAITERS} WHERE w.nonce<>? AND p.presence IS NOT NULL`).all(except),
    ).map((row) => String(row.presence));
  } finally {
    db.close();
  }
  await Promise.all(tokens.map((token) => wakeProcessPresence(token)));
}

/** Returns the number of rows the statement changed. */
export async function update(
  directory: string,
  sql: string,
  ...values: (string | number)[]
): Promise<number> {
  const db = await database(directory);
  try {
    return Number(db.prepare(sql).run(...values).changes);
  } finally {
    db.close();
  }
}
