// ADR-0854: where each provider session's send-back record is kept. Host-private state beside the
// turn judgments, one record per session in one database (ADR-1217), every change made in one short
// transaction, and bounded, so a long-lived host never grows it and a tool call reads only its own
// session.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { isSqliteUnusableFile, withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  MAXIMUM_SEND_BACKS,
  PROMISE_UNASKED_REASONS,
  type RuleSendBack,
  type RuleSendBackRecord,
} from "./owner-rule-send-back-record.js";
import { TURN_JUDGMENT_STATE_ROOT } from "./owner-rule-turn-judgments.js";
import { ensurePrivateDirectories } from "./private-directory.js";
import {
  SESSION_RECORD_DATABASE_SUFFIX,
  useSessionRecords,
  type SessionRecordDatabase,
  type SessionRecordRow,
} from "./session-record-database.js";
import { removeOldSessionRecordFiles } from "./session-record-files.js";

/** Where releases before ADR-1217 kept each record as a file of its own. */
const DIRECTORY = `${TURN_JUDGMENT_STATE_ROOT}/send-backs`;
/** What those releases hold while they read and rewrite such a file. */
const EARLIER_LOCK = `${DIRECTORY}.lock`;
const DATABASE = `${DIRECTORY}${SESSION_RECORD_DATABASE_SUFFIX}`;
const KIND = "session";
const FILE = /^[a-f0-9]{32}\.json$/u;
/** Sessions whose record is kept; the least recently changed go first. */
export const MAXIMUM_SEND_BACK_SESSIONS = 256;
const MAXIMUM_BYTES = 256 * 1024;
const SESSION_BOUND = { maximum: MAXIMUM_SEND_BACK_SESSIONS, rest: MAXIMUM_SEND_BACK_SESSIONS };
/** A read waits only while a database is being made or recovered. */
const READ_WAIT_MS = 2_000;

/** One provider session, as its record is named. */
export interface SendBackSession {
  provider: "claude" | "codex";
  providerSessionId: string;
}

const recordName = (session: SendBackSession) =>
  createHash("sha256")
    .update(`${session.provider}\0${session.providerSessionId}`)
    .digest("hex")
    .slice(0, 32);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const OUTCOMES = new Set<unknown>(["pending", "kept", "broken_again"]);
const SOURCES = new Set<unknown>(["line_check", "turn_judgment"]);
const PARTS = new Set<unknown>(["turn", "after_hold"]);
const UNASKED = new Set<unknown>(PROMISE_UNASKED_REASONS);
const isRange = (value: unknown): value is { start: number; end: number } =>
  isObject(value) && Number.isSafeInteger(value.start) && Number.isSafeInteger(value.end);

const isTime = (value: unknown) => value === undefined || typeof value === "string";
const isPromise = (value: unknown): boolean =>
  isObject(value) &&
  typeof value.agentId === "string" &&
  typeof value.endedAt === "string" &&
  Number.isSafeInteger(value.through) &&
  Array.isArray(value.quotes) &&
  value.quotes.length > 0 &&
  value.quotes.every((quote) => typeof quote === "string") &&
  isTime(value.asking) &&
  (value.checks === undefined || Number.isSafeInteger(value.checks)) &&
  (value.unasked === undefined || UNASKED.has(value.unasked));

function sendBackOf(value: unknown): RuleSendBack | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    !SOURCES.has(value.source) ||
    typeof value.ruleId !== "string" ||
    typeof value.rule !== "string" ||
    typeof value.quote !== "string" ||
    (value.path !== null && typeof value.path !== "string") ||
    (value.range !== null && !isRange(value.range)) ||
    typeof value.foundAt !== "string" ||
    !OUTCOMES.has(value.outcome)
  )
    return null;
  const turn = value.turn;
  if (
    turn !== undefined &&
    (!isObject(turn) || typeof turn.key !== "string" || !PARTS.has(turn.part))
  )
    return null;
  if (
    (value.deliveredAt === undefined) !== (value.deliveredOffset === undefined) ||
    (value.deliveredAt !== undefined && typeof value.deliveredAt !== "string") ||
    (value.deliveredOffset !== undefined && !Number.isSafeInteger(value.deliveredOffset)) ||
    (value.at !== undefined && !Number.isSafeInteger(value.at)) ||
    !isTime(value.endedAt) ||
    !isTime(value.coveredAt) ||
    (value.promise !== undefined && !isPromise(value.promise))
  )
    return null;
  return value as unknown as RuleSendBack;
}

function recordOf(value: unknown): RuleSendBackRecord | null {
  if (
    !isObject(value) ||
    (value.provider !== "claude" && value.provider !== "codex") ||
    (value.transcriptPath !== null && typeof value.transcriptPath !== "string") ||
    !Number.isSafeInteger(value.checkedTo) ||
    !isObject(value.unchecked) ||
    !Number.isSafeInteger(value.unchecked.stretches) ||
    !Number.isSafeInteger(value.unchecked.bytes) ||
    (value.retold !== undefined &&
      (!isObject(value.retold) ||
        !Number.isSafeInteger(value.retold.messages) ||
        typeof value.retold.earlierNotCounted !== "boolean")) ||
    typeof value.updatedAt !== "string" ||
    !Array.isArray(value.sendBacks)
  )
    return null;
  const checking = value.checking;
  if (
    checking !== undefined &&
    (!isObject(checking) || typeof checking.since !== "string" || !isRange(checking))
  )
    return null;
  const sendBacks = value.sendBacks.map(sendBackOf);
  if (sendBacks.includes(null)) return null;
  return value as unknown as RuleSendBackRecord;
}

/** The record exists and cannot be read, so nothing reads it as empty or writes over it. */
export class SendBackRecordUnreadableError extends Error {
  constructor(
    readonly path: string,
    options?: { cause: unknown },
  ) {
    super(
      `The send-back record ${path} exists but cannot be read; nothing was written over it.`,
      options,
    );
    this.name = "SendBackRecordUnreadableError";
  }
}

/** A missing file is null; one that cannot be read throws, so nothing writes over it. */
async function readRecordFile(path: string): Promise<RuleSendBackRecord | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new SendBackRecordUnreadableError(path, { cause: error });
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAXIMUM_BYTES)
      throw new SendBackRecordUnreadableError(path);
    const record = recordOf(JSON.parse(await handle.readFile("utf8")));
    if (record === null) throw new SendBackRecordUnreadableError(path);
    return record;
  } catch (error) {
    if (error instanceof SendBackRecordUnreadableError) throw error;
    throw new SendBackRecordUnreadableError(path, { cause: error });
  } finally {
    await handle.close();
  }
}

const earlierFile = (root: string, name: string) => resolve(root, DIRECTORY, `${name}.json`);

/** The names of the records that stand as files: none once the database took them in. */
async function earlierNames(root: string): Promise<string[]> {
  const names = await readdir(resolve(root, DIRECTORY)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names.filter((name) => FILE.test(name)).map((name) => name.slice(0, -".json".length));
}

const present = (path: string) =>
  lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );

const rowOf = (name: string, record: RuleSendBackRecord): SessionRecordRow => ({
  name,
  kind: KIND,
  content: writtenText(record),
  // A record whose time does not read is the first to go.
  changedAt: Date.parse(record.updatedAt) || 0,
});

/**
 * The database. It never takes an unusable file's place: what was sent back would be lost with it.
 * No file of an earlier release is taken in when it is made, but each at the first use of its
 * session, so one that cannot be read stays where it is and keeps saying so.
 */
const databaseOf = (root: string): SessionRecordDatabase => ({
  path: resolve(root, DATABASE),
  unusable: "refuse",
});

function parsed(path: string, { name, content }: SessionRecordRow): RuleSendBackRecord {
  const unreadable = (cause: unknown) =>
    new SendBackRecordUnreadableError(`${path}#${name}`, { cause });
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    throw unreadable(error);
  }
  const record = recordOf(value);
  if (record === null) throw unreadable("unknown_shape");
  return record;
}

/**
 * The session's record from its row and its file. A file beside a row was written by a process of an
 * earlier release after the row was made, or was left by one that ended before it removed it: what
 * the file sent back and the row does not know is added.
 */
function joined(
  row: RuleSendBackRecord | null,
  file: RuleSendBackRecord | null,
): RuleSendBackRecord | null {
  if (row === null || file === null) return row ?? file;
  const known = new Set(row.sendBacks.map(({ id }) => id));
  const added = file.sendBacks.filter(({ id }) => !known.has(id));
  return added.length === 0 ? row : { ...row, sendBacks: [...row.sendBacks, ...added] };
}

async function use<T>(
  root: string,
  options: { write: boolean; waitMs: number },
  run: Parameters<typeof useSessionRecords<T>>[2],
): Promise<T> {
  const database = databaseOf(root);
  try {
    return await useSessionRecords(database, options, run);
  } catch (error) {
    if (!isSqliteUnusableFile(error)) throw error;
    throw new SendBackRecordUnreadableError(database.path, { cause: error });
  }
}

/** One session's record as it reads now; null for a session with none. */
export async function readSendBackRecord(
  root: string,
  session: SendBackSession,
): Promise<RuleSendBackRecord | null> {
  const name = recordName(session);
  const file = await readRecordFile(earlierFile(root, name));
  const { path } = databaseOf(root);
  if (!(await present(path))) return file;
  const row = await use(root, { write: false, waitMs: READ_WAIT_MS }, (records) =>
    records.read(name),
  );
  return joined(row && parsed(path, row), file);
}

/** The newest send-backs whose file is at most what a reader reads; the oldest go first. */
function writtenText(record: RuleSendBackRecord): string {
  let kept = { ...record, sendBacks: record.sendBacks.slice(-MAXIMUM_SEND_BACKS) };
  let text = `${JSON.stringify(kept)}\n`;
  while (Buffer.byteLength(text) > MAXIMUM_BYTES && kept.sendBacks.length > 0) {
    kept = { ...kept, sendBacks: kept.sendBacks.slice(1) };
    text = `${JSON.stringify(kept)}\n`;
  }
  return text;
}

/**
 * Changes one session's record in one transaction: `change` gets the record as it reads now, or
 * null for a session with none, and returns the record to write, or null to write nothing, with its
 * own result. It waits for another writer at most `waitMs`, and while a file of an earlier release is
 * there as long again for that release's lock; past it this throws and nothing was written. A record that cannot be read throws `SendBackRecordUnreadableError` and is never written
 * over. `change` may run again after a wait, so it changes nothing of its own.
 */
export async function updateSendBackRecord<T>(
  root: string,
  session: SendBackSession,
  change: (current: RuleSendBackRecord | null) => { record: RuleSendBackRecord | null; result: T },
  options: { waitMs: number },
): Promise<T> {
  await ensurePrivateDirectories(root, [TURN_JUDGMENT_STATE_ROOT]);
  const name = recordName(session);
  const path = earlierFile(root, name);
  const waitMs = Math.max(0, options.waitMs);
  // A file that comes after this look is neither read nor removed: the next change takes it in.
  if (!(await present(path))) return changeRow(root, name, null, change, waitMs);
  // A process of the earlier release writes the file under this lock. Without it, what that process
  // adds between the read and the removal would go with the file.
  return withSqliteFileLock(
    resolve(root, EARLIER_LOCK),
    () => changeRow(root, name, path, change, waitMs),
    { waitMs },
  );
}

/** One change of the row, with what the file at `earlierPath` holds; null leaves files alone. */
async function changeRow<T>(
  root: string,
  name: string,
  earlierPath: string | null,
  change: (current: RuleSendBackRecord | null) => { record: RuleSendBackRecord | null; result: T },
  waitMs: number,
): Promise<T> {
  const file = earlierPath === null ? null : await readRecordFile(earlierPath);
  const { path: databasePath } = databaseOf(root);
  const { written, added, result } = await use(root, { write: true, waitMs }, (records) => {
    const row = records.read(name);
    const changed = change(joined(row && parsed(databasePath, row), file));
    if (changed.record !== null) {
      records.write(rowOf(name, changed.record));
      if (row === null) records.bound(KIND, SESSION_BOUND, name);
    }
    return {
      written: changed.record,
      added: changed.record !== null && row === null,
      result: changed.result,
    };
  });
  // The row holds all of the file from here on.
  if (earlierPath !== null && written !== null && file !== null)
    await rm(earlierPath, { force: true });
  if (written !== null && added)
    await removeOldSessionRecordFiles(root, DIRECTORY, FILE, new Date(written.updatedAt));
  return result;
}

/**
 * Every session's record last changed at or after `since`, and how many could not be read, which a
 * report says instead of counting them as checked.
 */
export async function readSendBackRecords(
  root: string,
  since: Date,
): Promise<{ records: RuleSendBackRecord[]; unreadable: number }> {
  const { path } = databaseOf(root);
  const rows = (await present(path))
    ? await use(root, { write: false, waitMs: READ_WAIT_MS }, (records) => records.since(0))
    : [];
  const byName = new Map(rows.map((row) => [row.name, row]));
  const names = new Set([...byName.keys(), ...(await earlierNames(root))]);
  const records: RuleSendBackRecord[] = [];
  let unreadable = 0;
  for (const name of names) {
    try {
      const row = byName.get(name);
      const record = joined(
        row === undefined ? null : parsed(path, row),
        await readRecordFile(earlierFile(root, name)),
      );
      if (record !== null && Date.parse(record.updatedAt) >= since.getTime()) records.push(record);
    } catch {
      unreadable += 1;
    }
  }
  return { records, unreadable };
}
