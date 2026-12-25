// ADR-0738, "Each violation is recorded per agent and rule": the host-private record of turn
// judgments. Every `Stop` of the host writes it, so each write holds the file's lock, reads it,
// merges only the writer's own entries, and writes it back; a reader sees each entry as time has
// settled it (`owner-rule-turn-judgment-entry.ts`). It keeps the newest 7 days, at most 4,000
// judgments, and only as many of the newest as a reader reads: at most 16 MiB as written.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  entryOf,
  settledTurnJudgment,
  type TurnJudgmentEntry,
  unsettled,
} from "./owner-rule-turn-judgment-entry.js";
import { withUnjudgedStretch } from "./owner-rule-turn-stretch.js";

// The entry's contract moved to its own module; callers keep importing it from here.
export {
  settledTurnJudgment,
  TURN_JUDGMENT_PARKED_LIMIT_MS,
  TURN_JUDGMENT_PENDING_MS,
  TURN_JUDGMENT_UNJUDGED_MS,
  type TurnJudgmentAfterHold,
  type TurnJudgmentEntry,
  type TurnJudgmentSession,
  type TurnJudgmentStatus,
  type TurnJudgmentUncheckedReason,
  type TurnJudgmentViolation,
  turnJudgmentUnjudgedAt,
} from "./owner-rule-turn-judgment-entry.js";

export const TURN_JUDGMENT_STATE_ROOT = ".lervo/state/knowledge";
const STATE_FILE = "turn-judgments.json";
const LOCK_PATH = `${TURN_JUDGMENT_STATE_ROOT}/${STATE_FILE}.lock`;
const MAXIMUM_FILE_BYTES = 16 * 1024 * 1024;

export const TURN_JUDGMENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAXIMUM_TURN_JUDGMENTS = 4000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type BoundedFile =
  { status: "missing" } | { status: "unreadable" } | { status: "read"; text: string };

/** A state file of at most 16 MiB, opened without following a link, or why it was not read. */
export async function readTurnJudgmentStateFile(path: string): Promise<BoundedFile> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAXIMUM_FILE_BYTES) return { status: "unreadable" };
    return { status: "read", text: await handle.readFile("utf8") };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { status: "missing" }
      : { status: "unreadable" };
  } finally {
    await handle?.close();
  }
}

/**
 * Why a record that exists could not be read: `file`, it could not be opened, is not a regular
 * file, or is over 16 MiB; `json`, it is not JSON; `shape`, it is not a schema 1 record; `entry`,
 * one of its entries is not a judgment this reader knows, such as one a newer CLI wrote.
 */
export type TurnJudgmentRecordUnreadableReason = "file" | "json" | "shape" | "entry";

export type TurnJudgmentRecord =
  | { status: "read"; entries: TurnJudgmentEntry[] }
  | { status: "unreadable"; reason: TurnJudgmentRecordUnreadableReason };

/** The record's path under the evidence root, as the attention report names it. */
export const TURN_JUDGMENT_RECORD_PATH = `${TURN_JUDGMENT_STATE_ROOT}/${STATE_FILE}`;

/** The record exists and cannot be read, so nothing reads it as empty or writes over it. */
export class TurnJudgmentRecordUnreadableError extends Error {
  constructor(readonly reason: TurnJudgmentRecordUnreadableReason) {
    super(
      `The turn judgment record ${TURN_JUDGMENT_RECORD_PATH} exists but cannot be read (${reason}); nothing was read from it or written over it.`,
    );
    this.name = "TurnJudgmentRecordUnreadableError";
  }
}

/**
 * Every kept judgment as it reads at `now`, oldest first, or `unreadable` when a record exists but
 * cannot be read, or holds an entry that cannot; a missing record holds no judgments. An unread
 * entry makes the whole record unread, since a writer that left it out would erase it.
 */
export async function readTurnJudgmentRecord(root: string, now: Date): Promise<TurnJudgmentRecord> {
  const file = await readTurnJudgmentStateFile(resolve(root, TURN_JUDGMENT_RECORD_PATH));
  if (file.status === "missing") return { status: "read", entries: [] };
  if (file.status === "unreadable") return { status: "unreadable", reason: "file" };
  let value: unknown;
  try {
    value = JSON.parse(file.text);
  } catch {
    return { status: "unreadable", reason: "json" };
  }
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.entries))
    return { status: "unreadable", reason: "shape" };
  const entries = value.entries.map(entryOf);
  if (entries.includes(null)) return { status: "unreadable", reason: "entry" };
  return {
    status: "read",
    entries: kept(
      (entries as TurnJudgmentEntry[]).map((entry) => settledTurnJudgment(entry, now)),
      now,
    ),
  };
}

/**
 * Every kept judgment as it reads at `now`, oldest first; a missing record is empty. A record that
 * exists and cannot be read throws `TurnJudgmentRecordUnreadableError`, never reads as empty.
 */
export async function readTurnJudgments(root: string, now: Date): Promise<TurnJudgmentEntry[]> {
  const record = await readTurnJudgmentRecord(root, now);
  if (record.status === "unreadable") throw new TurnJudgmentRecordUnreadableError(record.reason);
  return record.entries;
}

/** The newest 7 days, at most 4,000, oldest first. */
function kept(entries: readonly TurnJudgmentEntry[], now: Date): TurnJudgmentEntry[] {
  return entries
    .filter((entry) => now.getTime() - Date.parse(entry.at) <= TURN_JUDGMENT_RETENTION_MS)
    .sort(
      (left, right) => left.at.localeCompare(right.at) || (left.turnKey < right.turnKey ? -1 : 1),
    )
    .slice(-MAXIMUM_TURN_JUDGMENTS);
}

const RECORD_FRAME_BYTES = Buffer.byteLength(
  `${JSON.stringify({ schemaVersion: 1, entries: [] })}\n`,
);

/**
 * The record as written: the newest of `entries` whose file is at most the 16 MiB a reader reads,
 * so a writer never leaves a record the next read refuses as `file` (ADR-0757). `entries` is
 * oldest first, as `kept` returns it, so the oldest go first.
 */
function writtenRecord(entries: readonly TurnJudgmentEntry[]): {
  entries: readonly TurnJudgmentEntry[];
  text: string;
} {
  const sizes = entries.map((entry) => Buffer.byteLength(JSON.stringify(entry)));
  // Each entry after the first also takes a comma.
  let bytes = sizes.reduce((total, size) => total + size + 1, RECORD_FRAME_BYTES - 1);
  let start = 0;
  while (start < entries.length && bytes > MAXIMUM_FILE_BYTES) {
    bytes -= sizes[start]! + 1;
    start += 1;
  }
  const written = entries.slice(start);
  return { entries: written, text: `${JSON.stringify({ schemaVersion: 1, entries: written })}\n` };
}

async function writeRecord(root: string, text: string): Promise<void> {
  let directory = resolve(root);
  for (const part of TURN_JUDGMENT_STATE_ROOT.split("/")) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const observed = await lstat(directory);
    if (!observed.isDirectory() || observed.isSymbolicLink())
      throw new Error("The turn judgment state directory is invalid.");
  }
  const temporary = resolve(directory, `.turn-judgments-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, {
      mode: 0o600,
      flag: "wx",
    });
    await chmod(temporary, 0o600);
    await rename(temporary, resolve(directory, STATE_FILE));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes `own`, one writer's entries, under the record's lock onto what it holds now: each
 * replaces the entry with its turn key, and every other entry stays as another writer left it.
 * A writer reads an entry before its calls and writes after them, so `readAs` names the copies it
 * read: an entry whose turn key one of them has is written only while the record still holds
 * that copy, as time alone may have settled it since, and otherwise is dropped, so nothing
 * another writer recorded meanwhile is undone. A turn the record does not hold yet starts where the
 * session's recorded turns end (`withUnjudgedStretch`), so its writer reads the stretch to judge
 * back from the record. An entry without an `afterHold` keeps the one the
 * record holds. With `only: "afterHold"`, each entry adds its `afterHold` to the entry the record holds now, where that one has none, and nothing else of it
 * is written: a second `Stop` read its named entries before its calls, and a judgment the
 * resident recorded meanwhile stays. The lock wait is at most `waitMs`; past it this throws the
 * lock's contention error, and nothing was written. `shape`, under the lock, gets the entries the
 * record will take and returns them as they are written, so a writer marks only those, such as the
 * entries a hold names; an entry of another turn key it returns is not written, and an entry it
 * leaves out stays as the record holds it. A record that exists and cannot be read is never
 * written over: this throws `TurnJudgmentRecordUnreadableError` and writes nothing.
 * Returns the turn keys of the entries written, so a writer acts only on what the record holds.
 */
export async function writeTurnJudgments(
  root: string,
  own: readonly TurnJudgmentEntry[],
  options: {
    now: Date;
    waitMs: number;
    /** The copies the writer read before its calls; see above. */
    readAs?: readonly TurnJudgmentEntry[];
    only?: "afterHold";
    shape?: (taken: readonly TurnJudgmentEntry[]) => readonly TurnJudgmentEntry[];
  },
): Promise<string[]> {
  if (own.length === 0) return [];
  return withSqliteFileLock(
    resolve(root, LOCK_PATH),
    async () => {
      const current = await readTurnJudgments(root, options.now);
      const held = new Map(current.map((entry) => [entry.turnKey, entry]));
      const read = new Map(
        (options.readAs ?? []).map((entry) => [entry.turnKey, unsettled(entry)]),
      );
      const replaced = new Map<string, TurnJudgmentEntry>();
      for (const entry of own) {
        const latest = held.get(entry.turnKey);
        const copy = read.get(entry.turnKey);
        if (copy !== undefined && (latest === undefined || unsettled(latest) !== copy)) continue;
        if (options.only !== "afterHold")
          replaced.set(
            entry.turnKey,
            // The turn's second `Stop` may have recorded its stretch while the first one judged.
            entry.afterHold === undefined && latest?.afterHold !== undefined
              ? { ...entry, afterHold: latest.afterHold }
              : latest === undefined
                ? withUnjudgedStretch(entry, current)
                : entry,
          );
        else if (latest !== undefined && latest.afterHold === undefined && entry.afterHold)
          replaced.set(entry.turnKey, {
            ...latest,
            updatedAt: entry.updatedAt,
            afterHold: entry.afterHold,
          });
      }
      if (replaced.size === 0) return [];
      const written = (options.shape?.([...replaced.values()]) ?? [...replaced.values()]).filter(
        (entry) => replaced.has(entry.turnKey),
      );
      const taken = new Set(written.map((entry) => entry.turnKey));
      const latest = current.filter((entry) => !taken.has(entry.turnKey));
      const record = writtenRecord(kept([...latest, ...written], options.now));
      await writeRecord(root, record.text);
      const stored = new Set(record.entries.map((entry) => entry.turnKey));
      return written.map((entry) => entry.turnKey).filter((turnKey) => stored.has(turnKey));
    },
    { waitMs: Math.max(0, options.waitMs) },
  );
}
