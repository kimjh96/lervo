// ADR-0854: where each provider session's send-back record is kept. Host-private state beside the
// turn judgments, one small file per session, every change made under one short lock, and pruned
// to a bound, so a long-lived host never grows it and a tool call reads only its own session.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import { isAssignmentScopes, withoutOldest } from "./assignment-scope-record.js";
import {
  MAXIMUM_SEND_BACKS,
  type RuleSendBack,
  type RuleSendBackRecord,
} from "./owner-rule-send-back-record.js";
import { TURN_JUDGMENT_STATE_ROOT } from "./owner-rule-turn-judgments.js";

const DIRECTORY = `${TURN_JUDGMENT_STATE_ROOT}/send-backs`;
const LOCK = `${TURN_JUDGMENT_STATE_ROOT}/send-backs.lock`;
const FILE = /^[a-f0-9]{32}\.json$/u;
/** Sessions whose record is kept; the least recently changed go first. */
export const MAXIMUM_SEND_BACK_SESSIONS = 256;
const MAXIMUM_BYTES = 256 * 1024;

/** One provider session, as its record is named. */
export interface SendBackSession {
  provider: "claude" | "codex";
  providerSessionId: string;
}

const fileName = (session: SendBackSession) =>
  `${createHash("sha256")
    .update(`${session.provider}\0${session.providerSessionId}`)
    .digest("hex")
    .slice(0, 32)}.json`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const OUTCOMES = new Set<unknown>(["pending", "kept", "broken_again"]);
const SOURCES = new Set<unknown>(["line_check", "turn_judgment"]);
const PARTS = new Set<unknown>(["turn", "after_hold"]);
const isRange = (value: unknown): value is { start: number; end: number } =>
  isObject(value) && Number.isSafeInteger(value.start) && Number.isSafeInteger(value.end);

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
    (value.at !== undefined && !Number.isSafeInteger(value.at))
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
    typeof value.updatedAt !== "string" ||
    !Array.isArray(value.sendBacks) ||
    (value.assignments !== undefined && !isAssignmentScopes(value.assignments))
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

/** One session's record as it reads now, without the lock; null for a session with none. */
export function readSendBackRecord(
  root: string,
  session: SendBackSession,
): Promise<RuleSendBackRecord | null> {
  return readRecordFile(resolve(root, DIRECTORY, fileName(session)));
}

async function stateDirectory(root: string): Promise<string> {
  let directory = resolve(root);
  for (const part of DIRECTORY.split("/")) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const observed = await lstat(directory);
    if (!observed.isDirectory() || observed.isSymbolicLink())
      throw new Error("The send-back state directory is invalid.");
  }
  return directory;
}

/**
 * The newest send-backs whose file is at most what a reader reads; the oldest go first, and then
 * the oldest judged assignments, which the list counts as dropped.
 */
function writtenText(record: RuleSendBackRecord): string {
  let kept = { ...record, sendBacks: record.sendBacks.slice(-MAXIMUM_SEND_BACKS) };
  let text = `${JSON.stringify(kept)}\n`;
  while (Buffer.byteLength(text) > MAXIMUM_BYTES && kept.sendBacks.length > 0) {
    kept = { ...kept, sendBacks: kept.sendBacks.slice(1) };
    text = `${JSON.stringify(kept)}\n`;
  }
  while (Buffer.byteLength(text) > MAXIMUM_BYTES && (kept.assignments?.entries.length ?? 0) > 0) {
    kept = { ...kept, assignments: withoutOldest(kept.assignments!, 1) };
    text = `${JSON.stringify(kept)}\n`;
  }
  return text;
}

async function writeRecordFile(directory: string, name: string, text: string): Promise<void> {
  const temporary = resolve(directory, `.send-back-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, resolve(directory, name));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Removes the least recently changed records past the bound, never `keep`. */
async function prune(directory: string, keep: string): Promise<void> {
  const names = (await readdir(directory)).filter((name) => FILE.test(name) && name !== keep);
  if (names.length < MAXIMUM_SEND_BACK_SESSIONS) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      modifiedAt: (await lstat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  dated.sort((left, right) => left.modifiedAt - right.modifiedAt);
  for (const entry of dated.slice(0, dated.length - (MAXIMUM_SEND_BACK_SESSIONS - 1)))
    await rm(resolve(directory, entry.name), { force: true });
}

/**
 * Changes one session's record under the lock: `change` gets the record as it reads now, or null
 * for a session with none, and returns the record to write, or null to write nothing, with its own
 * result. The lock wait is at most `waitMs`; past it this throws and nothing was written. A file
 * that cannot be read throws `SendBackRecordUnreadableError` and is never written over.
 */
export async function updateSendBackRecord<T>(
  root: string,
  session: SendBackSession,
  change: (current: RuleSendBackRecord | null) => { record: RuleSendBackRecord | null; result: T },
  options: { waitMs: number },
): Promise<T> {
  const directory = await stateDirectory(root);
  const name = fileName(session);
  return withSqliteFileLock(
    resolve(root, LOCK),
    async () => {
      const current = await readRecordFile(resolve(directory, name));
      const { record, result } = change(current);
      if (record !== null) {
        await writeRecordFile(directory, name, writtenText(record));
        if (current === null) await prune(directory, name);
      }
      return result;
    },
    { waitMs: Math.max(0, options.waitMs) },
  );
}

/**
 * Every session's record last changed at or after `since`, and how many files could not be read,
 * which a report says instead of counting them as checked.
 */
export async function readSendBackRecords(
  root: string,
  since: Date,
): Promise<{ records: RuleSendBackRecord[]; unreadable: number }> {
  const directory = resolve(root, DIRECTORY);
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const records: RuleSendBackRecord[] = [];
  let unreadable = 0;
  for (const name of names.filter((item) => FILE.test(item))) {
    const record = await readRecordFile(resolve(directory, name)).catch(() => undefined);
    if (record === undefined) unreadable += 1;
    else if (record !== null && Date.parse(record.updatedAt) >= since.getTime())
      records.push(record);
  }
  return { records, unreadable };
}
