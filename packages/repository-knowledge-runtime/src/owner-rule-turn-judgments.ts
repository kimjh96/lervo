// ADR-0738, "Each violation is recorded per agent and rule": the host-private record of turn
// judgments. Every `Stop` of the host writes it, so each write holds the file's lock, reads it,
// merges only the writer's own entries, and writes it back; a reader sees a `pending` entry whose
// handler was ended as `unchecked` (`hook_ended`), and an entry left `unchecked` for a day, or
// one whose words no judgment can read again, as `unjudged`. It keeps the newest 7 days, at most
// 4,000 judgments, and only as many of the newest as a reader reads: at most 16 MiB as written.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  canonicalJson,
  type OwnerRuleTurnItemKind,
  type OwnerRuleTurnResult,
} from "@lervo/repository-knowledge";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

export const TURN_JUDGMENT_STATE_ROOT = ".lervo/state/knowledge";
const STATE_FILE = "turn-judgments.json";
const LOCK_PATH = `${TURN_JUDGMENT_STATE_ROOT}/${STATE_FILE}.lock`;
const MAXIMUM_FILE_BYTES = 16 * 1024 * 1024;

export const TURN_JUDGMENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAXIMUM_TURN_JUDGMENTS = 4000;
/** A `pending` entry older than this was left by a handler the provider ended. */
export const TURN_JUDGMENT_PENDING_MS = 60_000;
/** An entry still `unchecked` this long after its turn is never judged. */
export const TURN_JUDGMENT_UNJUDGED_MS = 24 * 60 * 60 * 1000;

export type TurnJudgmentStatus = "pending" | "judged" | "unchecked" | "unjudged";
/**
 * Why a turn was not judged. `budget`: its `Stop` had under 8 seconds left. `hook_ended`: the
 * handler was ended while it judged. `record_unwritable`: the `pending` entry could not be written
 * in time, so no call was made. `call_failed`, `timeout`, `response_invalid`: a call failed, ran
 * out of time, or answered outside its contract. `check_unfinished`: the judgment finished, and
 * the check of a violation it named did not. `transcript_unreadable`, `rules_unreadable`, and
 * `work_unreadable`: what the judgment reads could not be read; the last is the agent's open work
 * records, which a promise in its last message is judged against (ADR-0747).
 */
export type TurnJudgmentUncheckedReason =
  | "budget"
  | "hook_ended"
  | "record_unwritable"
  | "call_failed"
  | "timeout"
  | "response_invalid"
  | "check_unfinished"
  | "transcript_unreadable"
  | "rules_unreadable"
  | "work_unreadable";

export interface TurnJudgmentViolation {
  ruleId: string;
  kind: OwnerRuleTurnItemKind;
  index: number;
  /** At most 300 characters, from the message or action it names. */
  quote: string;
  judgmentDigest: string;
  checkDigest: string;
}

/** What the second `Stop` found in what a held turn wrote after its first `Stop`. */
export interface TurnJudgmentAfterHold {
  status: Exclude<TurnJudgmentStatus, "pending" | "unjudged">;
  reason?: TurnJudgmentUncheckedReason;
  violations: TurnJudgmentViolation[];
  /**
   * The turn key of a later turn of the session whose first `Stop` held for what this records,
   * or for the entry's own violations no hold had reached: that turn's `afterHold` then says
   * whether they were put right (ADR-0753).
   */
  heldBy?: string;
  /** The holder's own: what its second `Stop` read, and when, for the resident (ADR-0764). */
  transcript?: { path: string; start: number; end: number };
  at?: string;
  /** On an entry the hold named: the holding turn's key, judged again with it. */
  by?: string;
  /** The resident's unfinished judgments and its judgment calls, as on a turn's entry. */
  residentAttempts?: number;
  residentJudgeCalls?: number;
}

/** Where a judged turn ran: its provider session and its Lervo conversation. */
export interface TurnJudgmentSession {
  id: string;
  conversationId: string | null;
}

export interface TurnJudgmentEntry {
  /** One turn of one session: the digest of its session and the start of its transcript range. */
  turnKey: string;
  /** When the turn first ended. */
  at: string;
  updatedAt: string;
  agentId: string | null;
  sessionDigest: string;
  /**
   * The provider's session ID and the Lervo conversation the session ran in, as the first `Stop`
   * knew them, so a quote names where its turn is after its transcript is gone. Absent on entries
   * written before they were recorded; `conversationId` is null for a session no conversation ran.
   */
  session?: TurnJudgmentSession;
  turnDigest: string;
  /** The provider the agent ran on. */
  provider: string;
  /** The provider and model that judged the turn, once a call was made. */
  judge: { provider: string; model: string | null } | null;
  status: TurnJudgmentStatus;
  reason?: TurnJudgmentUncheckedReason;
  /** `turn` when the transcript gave the whole turn; `last_message` when only that was judged. */
  basis?: "turn" | "last_message";
  rules: { ruleId: string; contentHash: string; result: OwnerRuleTurnResult }[];
  violations: TurnJudgmentViolation[];
  /** Where the turn's words are, so a later judgment reads them again; null when unknown. */
  transcript: { path: string; start: number; end: number } | null;
  /** Judgments the knowledge resident attempted on this unchecked turn and could not finish. */
  residentAttempts?: number;
  /** Judgment calls the knowledge resident made for this turn, including those whose checks were held back. */
  residentJudgeCalls?: number;
  /** The first `Stop` kept the turn open once, for its own or an earlier turn's confirmed violations. */
  held?: true;
  /**
   * An earlier turn's entry: the turn key of the later turn whose first `Stop` held for its
   * violations. Its `afterHold` then says whether that turn put them right; what that turn wrote is
   * counted on that turn's entry, never on this one (ADR-0744).
   */
  heldBy?: string;
  afterHold?: TurnJudgmentAfterHold;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const STATUSES = new Set<unknown>(["pending", "judged", "unchecked", "unjudged"]);

function entryOf(value: unknown): TurnJudgmentEntry | null {
  if (
    !isRecord(value) ||
    typeof value.turnKey !== "string" ||
    !Number.isFinite(Date.parse(String(value.at))) ||
    !Number.isFinite(Date.parse(String(value.updatedAt))) ||
    !STATUSES.has(value.status) ||
    !Array.isArray(value.rules) ||
    !Array.isArray(value.violations) ||
    typeof value.sessionDigest !== "string" ||
    (value.session !== undefined && !isSession(value.session))
  )
    return null;
  return value as unknown as TurnJudgmentEntry;
}

const isSession = (value: unknown): value is TurnJudgmentSession =>
  isRecord(value) &&
  typeof value.id === "string" &&
  (value.conversationId === null || typeof value.conversationId === "string");

/**
 * What `entry` reads as at `now`: an abandoned `pending` is unchecked, and an unchecked turn is
 * unjudged once a day old or when no transcript range names its words (ADR-0745). Such a turn
 * was judged from its last message alone, which is not kept, so no later judgment can read it.
 */
export function settledTurnJudgment(entry: TurnJudgmentEntry, now: Date): TurnJudgmentEntry {
  const age = now.getTime() - Date.parse(entry.updatedAt);
  if (entry.status === "pending" && age > TURN_JUDGMENT_PENDING_MS)
    entry = { ...entry, status: "unchecked", reason: "hook_ended" };
  if (
    entry.status === "unchecked" &&
    (entry.transcript === null || now.getTime() - Date.parse(entry.at) > TURN_JUDGMENT_UNJUDGED_MS)
  )
    return { ...entry, status: "unjudged" };
  return entry;
}

/**
 * What `entry` is under every settlement time alone makes: `settledTurnJudgment` only turns an
 * abandoned `pending` into `unchecked` (`hook_ended`) and an `unchecked` into `unjudged`, and no
 * writer writes either result itself, so two reads of one entry at different times agree here.
 */
function unsettled(entry: TurnJudgmentEntry): string {
  const open =
    entry.status === "pending"
      ? { ...entry, status: "unchecked" as const, reason: "hook_ended" as const }
      : entry;
  return canonicalJson(open.status === "unjudged" ? { ...open, status: "unchecked" } : open);
}

/** When an `unjudged` turn became so: when it ended if no transcript range names its words, else a day later. */
export function turnJudgmentUnjudgedAt(entry: TurnJudgmentEntry): string {
  return entry.transcript === null
    ? entry.at
    : new Date(Date.parse(entry.at) + TURN_JUDGMENT_UNJUDGED_MS).toISOString();
}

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
 * another writer recorded meanwhile is undone. With `only: "afterHold"`, each entry adds its
 * `afterHold` to the entry the record holds now, where that one has none, and nothing else of it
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
        if (options.only !== "afterHold") replaced.set(entry.turnKey, entry);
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
