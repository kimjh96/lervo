// The host's check slots (ADR-0717): one private SQLite database whose every decision runs in one
// immediate transaction, so two processes never admit on the same snapshot. It keeps tickets and
// the numbers of finished waits, never a command, path, repository, or session.
import { lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  isSqliteLockContention,
  openSqliteDatabase,
  restrictSqliteFileToOwner,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

import {
  type CheckSlotStanding,
  type CheckSlotTicket,
  checkSlotStanding,
  checkSlotTicketLive,
  defaultCheckSlotCap,
} from "./check-slot-admission.js";

export type CheckSlotWaitOutcome = "admitted" | "gave_up" | "abandoned";

export interface CheckSlotCap {
  readonly cap: number;
  /** `auto` from the host's parallelism, or `set` with `lervo host check-slots cap`. */
  readonly source: "auto" | "set";
  readonly parallelism: number;
}

export interface CheckSlotPoll {
  readonly standing: CheckSlotStanding;
  readonly cap: CheckSlotCap;
}

/** What the slots hold now and what the last hour's waits came to: counts and durations only. */
export interface CheckSlotSnapshot {
  readonly cap: CheckSlotCap;
  readonly holding: number;
  readonly waiting: number;
  /** How long the oldest live waiting ticket has waited, or 0. */
  readonly longestCurrentWaitMs: number;
  readonly lastHour: {
    /** Waits that lasted at least a second, whatever their outcome. */
    readonly waited: number;
    readonly longestWaitMs: number;
    readonly gaveUp: number;
    readonly abandoned: number;
    /** When the first of these waits ended, or null. */
    readonly since: string | null;
  };
}

export interface CheckSlotStore {
  /** Removes tickets that no longer count, refreshes or adds `ticket`, and admits it on its turn. */
  poll(ticket: string, ownerPid: number, now: number): CheckSlotPoll;
  /** Makes `ownerPid` the ticket's owner and refreshes it; false when the ticket is gone. */
  refresh(ticket: string, ownerPid: number, now: number): boolean;
  release(ticket: string): void;
  recordWait(endedAt: number, waitedMs: number, outcome: CheckSlotWaitOutcome): void;
  snapshot(now: number): CheckSlotSnapshot;
  /** Sets the host's cap, or returns it to the default with null. */
  setCap(cap: number | null): CheckSlotCap;
  close(): void;
}

/** Waits are kept for a day, at most this many. */
const WAIT_RETENTION_MS = 24 * 60 * 60 * 1000;
const WAIT_RETENTION_ROWS = 2000;
const HOUR_MS = 60 * 60 * 1000;
/** A wait shorter than this is an admission, not a wait anyone saw. */
const NOTICED_WAIT_MS = 1000;

/**
 * `~/.lervo/state/check-slots`, beside the knowledge provider admission (ADR-0675), unless an
 * absolute `LERVO_CHECK_SLOT_DIRECTORY` names another. The test setup sets it, so a test that runs
 * a verification suite never waits in the host's line (ADR-0793).
 */
export function defaultCheckSlotDirectory(
  home: string = homedir(),
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const named = environment.LERVO_CHECK_SLOT_DIRECTORY;
  if (named !== undefined && isAbsolute(named)) return named;
  return join(home, ".lervo", "state", "check-slots");
}

export class CheckSlotStoreUnavailable extends Error {
  constructor(readonly code: "check_slot_directory_unsafe" | "check_slot_database_unsafe") {
    super(code);
  }
}

/**
 * Another process held the database past its five-second wait. Nothing was decided, so the
 * caller asks again: under load this is the slots working, not the slots unavailable.
 */
export class CheckSlotStoreBusy extends Error {
  constructor() {
    super("check_slot_store_busy");
  }
}

/** `work`, with a lock held elsewhere past the wait reported as {@link CheckSlotStoreBusy}. */
function busyAware<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (isSqliteLockContention(error)) throw new CheckSlotStoreBusy();
    throw error;
  }
}

function openDatabase(directory: string): DatabaseSync {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const folder = lstatSync(directory);
  if (!folder.isDirectory() || folder.isSymbolicLink())
    throw new CheckSlotStoreUnavailable("check_slot_directory_unsafe");
  const path = join(directory, "slots.sqlite");
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file !== undefined && (!file.isFile() || file.isSymbolicLink()))
    throw new CheckSlotStoreUnavailable("check_slot_database_unsafe");
  const db = openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
  restrictSqliteFileToOwner(path);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tickets (
      ticket TEXT PRIMARY KEY, owner_pid INTEGER NOT NULL, requested_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL, admitted_at INTEGER);
    CREATE TABLE IF NOT EXISTS waits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ended_at INTEGER NOT NULL, waited_ms INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('admitted', 'gave_up', 'abandoned')));
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);`);
  return db;
}

interface TicketRow {
  ticket: string;
  owner_pid: number;
  requested_at: number;
  last_seen_at: number;
  admitted_at: number | null;
}

const ticketOf = (row: TicketRow): CheckSlotTicket => ({
  ticket: row.ticket,
  ownerPid: Number(row.owner_pid),
  requestedAt: Number(row.requested_at),
  lastSeenAt: Number(row.last_seen_at),
  admittedAt: row.admitted_at === null ? null : Number(row.admitted_at),
});

/** Runs `work` in one immediate transaction, rolled back when it throws. */
function immediately<T>(db: DatabaseSync, work: () => T): T {
  return busyAware(() => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // A statement that failed this way may already have ended the transaction.
      }
      throw error;
    }
  });
}

/**
 * Opens the host's check slots in `directory`. `alive` tells whether a process still runs, and
 * `parallelism` sets the default cap.
 */
export function openCheckSlotStore(input: {
  directory: string;
  parallelism: number;
  alive: (pid: number) => boolean;
}): CheckSlotStore {
  const db = openDatabase(input.directory);
  const tickets = () =>
    (db.prepare("SELECT * FROM tickets").all() as unknown as TicketRow[]).map(ticketOf);
  const cap = (): CheckSlotCap => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'cap'").get() as
      { value: number } | undefined;
    return row === undefined
      ? {
          cap: defaultCheckSlotCap(input.parallelism),
          source: "auto",
          parallelism: input.parallelism,
        }
      : { cap: Number(row.value), source: "set", parallelism: input.parallelism };
  };
  const live = (now: number) =>
    tickets().filter((ticket) => checkSlotTicketLive(ticket, now, input.alive));
  return {
    poll: (ticket, ownerPid, now) =>
      immediately(db, () => {
        const remove = db.prepare("DELETE FROM tickets WHERE ticket = ?");
        for (const entry of tickets())
          if (!checkSlotTicketLive(entry, now, input.alive)) remove.run(entry.ticket);
        db.prepare(
          `INSERT INTO tickets (ticket, owner_pid, requested_at, last_seen_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (ticket) DO UPDATE SET owner_pid = excluded.owner_pid,
             last_seen_at = excluded.last_seen_at`,
        ).run(ticket, ownerPid, now, now);
        const current = cap();
        const standing = checkSlotStanding(tickets(), current.cap, ticket);
        if (standing.admitted)
          db.prepare(
            "UPDATE tickets SET admitted_at = ? WHERE ticket = ? AND admitted_at IS NULL",
          ).run(now, ticket);
        return { standing, cap: current };
      }),
    refresh: (ticket, ownerPid, now) =>
      busyAware(
        () =>
          db
            .prepare("UPDATE tickets SET owner_pid = ?, last_seen_at = ? WHERE ticket = ?")
            .run(ownerPid, now, ticket).changes > 0,
      ),
    release: (ticket) =>
      busyAware(() => {
        db.prepare("DELETE FROM tickets WHERE ticket = ?").run(ticket);
      }),
    recordWait: (endedAt, waitedMs, outcome) =>
      immediately(db, () => {
        db.prepare("INSERT INTO waits (ended_at, waited_ms, outcome) VALUES (?, ?, ?)").run(
          endedAt,
          Math.max(0, Math.round(waitedMs)),
          outcome,
        );
        db.prepare("DELETE FROM waits WHERE ended_at < ?").run(endedAt - WAIT_RETENTION_MS);
        db.prepare(
          "DELETE FROM waits WHERE id NOT IN (SELECT id FROM waits ORDER BY id DESC LIMIT ?)",
        ).run(WAIT_RETENTION_ROWS);
      }),
    snapshot: (now) => {
      const current = live(now);
      const waiting = current.filter((ticket) => ticket.admittedAt === null);
      const recent = db
        .prepare(
          `SELECT COUNT(*) AS waited, COALESCE(MAX(waited_ms), 0) AS longest,
             COALESCE(SUM(outcome = 'gave_up'), 0) AS gave_up,
             COALESCE(SUM(outcome = 'abandoned'), 0) AS abandoned, MIN(ended_at) AS since
           FROM waits WHERE ended_at >= ? AND (waited_ms >= ? OR outcome != 'admitted')`,
        )
        .get(now - HOUR_MS, NOTICED_WAIT_MS) as Record<string, number | null>;
      return {
        cap: cap(),
        holding: current.length - waiting.length,
        waiting: waiting.length,
        longestCurrentWaitMs: Math.max(0, ...waiting.map((ticket) => now - ticket.requestedAt)),
        lastHour: {
          waited: Number(recent.waited),
          longestWaitMs: Number(recent.longest),
          gaveUp: Number(recent.gave_up),
          abandoned: Number(recent.abandoned),
          since: recent.since === null ? null : new Date(Number(recent.since)).toISOString(),
        },
      };
    },
    setCap: (value) => {
      if (value === null) db.prepare("DELETE FROM settings WHERE key = 'cap'").run();
      else
        db.prepare(
          "INSERT INTO settings (key, value) VALUES ('cap', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        ).run(value);
      return cap();
    },
    close: () => db.close(),
  };
}
