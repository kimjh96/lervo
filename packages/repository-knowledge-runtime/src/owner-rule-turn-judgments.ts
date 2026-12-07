// ADR-0738, "Each violation is recorded per agent and rule": the host-private record of turn
// judgments. Every `Stop` of the host writes it, so each write holds the file's lock, reads it,
// merges only the writer's own entries, and writes it back; a reader sees a `pending` entry whose
// handler was ended as `unchecked` (`hook_ended`), and an entry left `unchecked` for a day, or
// one whose words no judgment can read again, as `unjudged`. It keeps the newest 7 days and at
// most 4,000 judgments.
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

const STATE_ROOT = ".lervo/state/knowledge";
const STATE_FILE = "turn-judgments.json";
const LOCK_PATH = `${STATE_ROOT}/${STATE_FILE}.lock`;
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
}

export interface TurnJudgmentEntry {
  /** One turn of one session: the digest of its session and the start of its transcript range. */
  turnKey: string;
  /** When the turn first ended. */
  at: string;
  updatedAt: string;
  agentId: string | null;
  sessionDigest: string;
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
    typeof value.sessionDigest !== "string"
  )
    return null;
  return value as unknown as TurnJudgmentEntry;
}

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

async function readFileState(path: string): Promise<BoundedFile> {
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

async function readFileBounded(path: string): Promise<string | null> {
  const file = await readFileState(path);
  return file.status === "read" ? file.text : null;
}

/**
 * Every kept judgment as it reads at `now`, oldest first, or `unreadable` when a record exists but
 * cannot be read or parsed; a missing record holds no judgments. A reader that must not pass over a
 * record it could not read (ADR-0744) uses this.
 */
export async function readTurnJudgmentRecord(
  root: string,
  now: Date,
): Promise<{ status: "read"; entries: TurnJudgmentEntry[] } | { status: "unreadable" }> {
  const file = await readFileState(resolve(root, STATE_ROOT, STATE_FILE));
  if (file.status === "missing") return { status: "read", entries: [] };
  if (file.status === "unreadable") return { status: "unreadable" };
  let value: unknown;
  try {
    value = JSON.parse(file.text);
  } catch {
    return { status: "unreadable" };
  }
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.entries))
    return { status: "unreadable" };
  return {
    status: "read",
    entries: kept(
      value.entries.flatMap((item) => {
        const entry = entryOf(item);
        return entry === null ? [] : [settledTurnJudgment(entry, now)];
      }),
      now,
    ),
  };
}

/** Every kept judgment as it reads at `now`, oldest first; a missing or unreadable record is empty. */
export async function readTurnJudgments(root: string, now: Date): Promise<TurnJudgmentEntry[]> {
  const record = await readTurnJudgmentRecord(root, now);
  return record.status === "read" ? record.entries : [];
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

async function writeRecord(root: string, entries: readonly TurnJudgmentEntry[]): Promise<void> {
  let directory = resolve(root);
  for (const part of STATE_ROOT.split("/")) {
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
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, entries })}\n`, {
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
 * leaves out stays as the record holds it.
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
      await writeRecord(root, kept([...latest, ...written], options.now));
      return written.map((entry) => entry.turnKey);
    },
    { waitMs: Math.max(0, options.waitMs) },
  );
}

const MISSES_FILE = "turn-judgment-misses.jsonl";
const MISSES_KEPT = "turn-judgment-misses.1.jsonl";
/** A misses file is set aside past this size; the one set aside before it is dropped. */
const MAXIMUM_MISSES_BYTES = 64 * 1024;

/**
 * Notes a turn whose judgment could not even be recorded, because the record's lock was not free
 * in time (owner rule `rule_71ba2fb394f82b0827829cd2`). It takes no lock: each note is one
 * appended line, so concurrent notes never undo each other, and the file is set aside once large.
 */
export async function noteUnrecordedTurnJudgment(
  root: string,
  note: { at: string; sessionDigest: string; agentId: string | null },
): Promise<void> {
  const directory = resolve(root, STATE_ROOT);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = resolve(directory, MISSES_FILE);
  const stats = await lstat(path).catch(() => null);
  if (stats !== null && stats.size > MAXIMUM_MISSES_BYTES)
    await rename(path, resolve(directory, MISSES_KEPT)).catch(() => undefined);
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    await handle.write(`${JSON.stringify(note)}\n`);
  } finally {
    await handle.close();
  }
}

/** The notes of unrecorded judgments within `sinceMs` of `now`, oldest first. */
export async function readUnrecordedTurnJudgments(
  root: string,
  now: Date,
  sinceMs: number,
): Promise<{ at: string; sessionDigest: string; agentId: string | null }[]> {
  const notes = [];
  for (const name of [MISSES_KEPT, MISSES_FILE]) {
    const text = await readFileBounded(resolve(root, STATE_ROOT, name));
    for (const line of text?.split("\n") ?? []) {
      try {
        const note = JSON.parse(line) as {
          at?: unknown;
          sessionDigest?: unknown;
          agentId?: unknown;
        };
        const at = typeof note.at === "string" ? Date.parse(note.at) : NaN;
        if (
          Number.isFinite(at) &&
          now.getTime() - at <= sinceMs &&
          typeof note.sessionDigest === "string" &&
          (note.agentId === null || typeof note.agentId === "string")
        )
          notes.push({
            at: note.at as string,
            sessionDigest: note.sessionDigest,
            agentId: note.agentId as string | null,
          });
      } catch {
        // A line that does not read notes nothing.
      }
    }
  }
  return notes.sort((left, right) => left.at.localeCompare(right.at));
}
