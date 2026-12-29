// ADR-1123: the checkouts in which each provider session has breaks of committed text to follow. The
// record of written breaks is a checkout's, and an agent moves on to another one before its turn
// ends, so the turn's end finds here where else to look. One small host-private file per session,
// every change made under one short lock, and pruned to a bound.
import { createHash } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import type { SendBackSession } from "./owner-rule-send-back-store.js";
import { TURN_JUDGMENT_STATE_ROOT } from "./owner-rule-turn-judgments.js";
import {
  ensurePrivateDirectory,
  readPrivateJsonFile,
  writePrivateJsonFile,
} from "./private-state-file.js";

const DIRECTORY = `${TURN_JUDGMENT_STATE_ROOT}/written-sessions`;
const LOCK = `${TURN_JUDGMENT_STATE_ROOT}/written-sessions.lock`;
/** How much of a session's digest names its list. */
const NAME_LENGTH = 32;
const FILE = new RegExp(`^[a-f0-9]{${NAME_LENGTH}}\\.json$`, "u");
const SCHEMA_VERSION = 1;
/** Sessions whose checkouts are kept; the least recently changed go first. */
const MAXIMUM_SESSIONS = 256;
/** The checkouts one session keeps, and so the most a turn's end looks at besides its own. */
const MAXIMUM_CHECKOUTS = 16;
const MAXIMUM_BYTES = 128 * 1024;

const fileOf = (root: string, { provider, providerSessionId }: SendBackSession) => {
  const digest = createHash("sha256").update(`${provider}\0${providerSessionId}`).digest("hex");
  return resolve(root, DIRECTORY, `${digest.slice(0, NAME_LENGTH)}.json`);
};

/** The list exists and cannot be read, so nothing reads it as empty or writes over it. */
class WrittenSessionUnreadableError extends Error {
  constructor(readonly path: string) {
    super(`The list ${path} exists but cannot be read; nothing was written over it.`);
    this.name = "WrittenSessionUnreadableError";
  }
}

interface SessionList {
  schemaVersion: typeof SCHEMA_VERSION;
  checkouts: string[];
}

const isList = (value: unknown): value is SessionList =>
  typeof value === "object" &&
  value !== null &&
  "schemaVersion" in value &&
  value.schemaVersion === SCHEMA_VERSION &&
  "checkouts" in value &&
  Array.isArray(value.checkouts) &&
  value.checkouts.every((checkout) => typeof checkout === "string");

async function readList(path: string): Promise<string[]> {
  const read = await readPrivateJsonFile(path, MAXIMUM_BYTES);
  if (read.status === "absent") return [];
  if (read.status === "invalid" || !isList(read.value))
    throw new WrittenSessionUnreadableError(path);
  return read.value.checkouts;
}

/** The checkouts the session has breaks to follow in, oldest first; throws when it cannot tell. */
export function writtenCheckoutsOf(root: string, session: SendBackSession): Promise<string[]> {
  return readList(fileOf(root, session));
}

/**
 * Removes the least recently changed lists past the bound. The caller holds the lock, so a list that
 * cannot be looked at is a failure, never an old one to remove.
 */
async function prune(directory: string): Promise<void> {
  const names = (await readdir(directory)).filter((name) => FILE.test(name));
  if (names.length <= MAXIMUM_SESSIONS) return;
  const dated = await Promise.all(
    names.map(async (name) => {
      const path = resolve(directory, name);
      return { path, changedAt: (await stat(path)).mtimeMs };
    }),
  );
  dated.sort((left, right) => left.changedAt - right.changedAt);
  for (const { path } of dated.slice(0, dated.length - MAXIMUM_SESSIONS))
    await rm(path, { force: true });
}

async function change(
  root: string,
  session: SendBackSession,
  next: (checkouts: string[]) => string[] | Promise<string[]>,
  waitMs: number,
): Promise<void> {
  const path = fileOf(root, session);
  await ensurePrivateDirectory(resolve(root, DIRECTORY));
  await withSqliteFileLock(
    resolve(root, LOCK),
    async () => {
      const current = await readList(path);
      const kept = await next(current);
      if (kept === current) return;
      if (kept.length === 0) return rm(path, { force: true });
      const list: SessionList = { schemaVersion: SCHEMA_VERSION, checkouts: kept };
      await writePrivateJsonFile(path, list);
      await prune(resolve(root, DIRECTORY));
    },
    { waitMs: Math.max(0, waitMs) },
  );
}

/**
 * Notes that the session has breaks to follow in `checkout`. It writes only for one not noted yet,
 * and past the bound the checkout noted first is forgotten: its own record keeps its breaks. It looks
 * under the lock, so one noted after its break was recorded is never lost to a `forget` running beside.
 */
export async function noteWrittenCheckout(
  root: string,
  session: SendBackSession,
  checkout: string,
  { waitMs }: { waitMs: number },
): Promise<void> {
  await change(
    root,
    session,
    (kept) => (kept.includes(checkout) ? kept : [...kept, checkout].slice(-MAXIMUM_CHECKOUTS)),
    waitMs,
  );
}

/**
 * Forgets a checkout once `nothingLeft` says, under the lock, that no break is left to follow there.
 */
export async function forgetWrittenCheckout(
  root: string,
  session: SendBackSession,
  checkout: string,
  { waitMs, nothingLeft }: { waitMs: number; nothingLeft: () => Promise<boolean> },
): Promise<void> {
  if (!(await writtenCheckoutsOf(root, session)).includes(checkout)) return;
  await change(
    root,
    session,
    async (kept) => ((await nothingLeft()) ? kept.filter((each) => each !== checkout) : kept),
    waitMs,
  );
}
