// Where a provider session's knowledge delivery state is kept (ADR-0687, delivery, "Once per
// session"): host-private files beside the session epochs, keyed by the session's digest, emptied
// when the provider's context no longer holds what was delivered, and pruned so a long-lived host
// never grows them. A subagent works in a context of its own, so it has a file of its own beside
// its session's (ADR-0941). The state itself is `terminal-knowledge-session-state.ts`, and
// its stored form `terminal-stored-knowledge-session.ts`.
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import {
  MAXIMUM_DELIVERED,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { withDeliveryChanges, type DeliveryChanges } from "./terminal-delivery-changes.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session-state.js";
import {
  parseKnowledgeSession,
  storedKnowledgeSession,
} from "./terminal-stored-knowledge-session.js";

export {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  emptiedKnowledgeSession,
  MAXIMUM_GOVERNING_TOLD_PATHS,
  filesLastWritten,
  withWrittenPaths,
  type CommittedElsewhere,
  type KnowledgeSessionBaseline,
  type TerminalKnowledgeSession,
  type UnprovenWrites,
} from "./terminal-knowledge-session-state.js";
export { withDeliveryChanges, type DeliveryChanges } from "./terminal-delivery-changes.js";

const SEGMENTS = [".lervo", "state", "terminal-integration", "knowledge-delivery"] as const;
/**
 * Bytes the file has for each mark a context keeps: about 110 for the mark, twice that for the same
 * rule in the sets held until the last two emptyings, and the rest for the state's other lists.
 */
const BYTES_PER_MARK = 512;
/**
 * The most a state's file may hold. A larger one reads as empty, so all that its context was given
 * would come again: it grows with the marks a context keeps.
 */
const MAXIMUM_BYTES = MAXIMUM_DELIVERED * BYTES_PER_MARK;

const SESSION_FILE = /^[a-f0-9]{32}\.json$/u;
const SUBAGENT_FILE = /^([a-f0-9]{32})-([a-f0-9]{32})\.json$/u;
/**
 * States kept of each kind, so many short subagents never take a session's own state away. Past
 * `maximum` the oldest go until `rest` are left, so the files' ages are read once in many new
 * sessions, not at every one.
 */
const KEPT_FILES = [
  { names: SESSION_FILE, maximum: 256, rest: 192 },
  { names: SUBAGENT_FILE, maximum: 256, rest: 192 },
] as const;

/**
 * How long a state rests before the same content is written again. The oldest files go first, so a
 * session at work keeps its file young, while its tool calls do not each replace it.
 */
const SAME_STATE_RESTS_MS = 60 * 60 * 1_000;
/** A state file is its owner's alone. */
const STATE_FILE_MODE = 0o600;

/** The 32 hex digits that name one provider session's host-private files. */
export function knowledgeSessionKey(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): string {
  return sha256(`${provider}\0${providerSessionId}`).slice("sha256:".length, 39);
}

/** The 32 hex digits that name one subagent's state among its session's. */
export function knowledgeSubagentKey(subagentId: string): string {
  return sha256(subagentId).slice("sha256:".length, 39);
}

function sessionFile(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  subagentKey: string | null,
): string {
  const session = knowledgeSessionKey(provider, providerSessionId);
  const name = subagentKey === null ? session : `${session}-${subagentKey}`;
  return resolve(root, ...SEGMENTS, `${name}.json`);
}

/**
 * The directory of knowledge delivery state, each level owner-only and never a link, as the
 * session epochs are; null when it does not exist and `create` is false.
 */
export async function knowledgeDeliveryStateDirectory(
  root: string,
  create: boolean,
): Promise<string | null> {
  const levels = SEGMENTS.map((_, index) => resolve(root, ...SEGMENTS.slice(0, index + 1)));
  // Every delivery asks several times, and the levels are there from the first one on.
  const present = await Promise.all(levels.map(isOwnDirectory));
  if (present.includes(false)) {
    if (!create) return null;
    for (const level of levels) {
      await mkdir(level, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      if (!(await isOwnDirectory(level))) return null;
    }
  }
  return levels.at(-1)!;
}

/** Whether `path` is a directory of its own; false only when nothing is there. */
async function isOwnDirectory(path: string): Promise<boolean> {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    // A level above is no directory.
    if (error.code === "ENOTDIR") throw unsafeDirectory();
    throw error;
  });
  if (stats === null) return false;
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw unsafeDirectory();
  return true;
}

function unsafeDirectory(): Error {
  return new Error("Unsafe knowledge delivery state directory.");
}

/**
 * The state of the session's own context, or of the subagent `subagentKey` names. A context never
 * seen, or one whose file is unreadable, received nothing.
 */
export async function readTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  subagentKey: string | null = null,
): Promise<TerminalKnowledgeSession> {
  if ((await knowledgeDeliveryStateDirectory(root, false)) === null)
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  const path = sessionFile(root, provider, providerSessionId, subagentKey);
  const stats = await lstat(path).catch(() => null);
  if (stats === null || !stats.isFile() || stats.size > MAXIMUM_BYTES)
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  try {
    return parseKnowledgeSession(await readFile(path, "utf8"));
  } catch {
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  }
}

/** The keys of the session's subagents whose state is kept. */
export async function subagentKnowledgeKeys(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<string[]> {
  const directory = await knowledgeDeliveryStateDirectory(root, false);
  if (directory === null) return [];
  const session = knowledgeSessionKey(provider, providerSessionId);
  return (await readdir(directory)).flatMap((name) => {
    const [, of, subagent] = SUBAGENT_FILE.exec(name) ?? [];
    return of === session && subagent !== undefined ? [subagent] : [];
  });
}

async function prune(directory: string, keep: string): Promise<void> {
  const all = await readdir(directory);
  for (const { names: kind, maximum, rest } of KEPT_FILES) {
    const names = all.filter((name) => kind.test(name));
    if (names.length <= maximum) continue;
    const dated = await Promise.all(
      names.map(async (name) => ({
        name,
        modifiedAt: (await lstat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
      })),
    );
    dated.sort(
      (left, right) =>
        Number(left.name === keep) - Number(right.name === keep) ||
        left.modifiedAt - right.modifiedAt,
    );
    for (const entry of dated.slice(0, dated.length - rest))
      await rm(resolve(directory, entry.name), { force: true });
  }
}

/**
 * Whether the file already holds `stored`, for its owner alone, and is young enough to stay as it
 * is. One that cannot be compared does not: replacing it mends a file that cannot be read, and
 * throws when that fails too.
 */
async function holdsState(path: string, stored: string): Promise<boolean> {
  try {
    const stats = await lstat(path);
    return (
      stats.isFile() &&
      (stats.mode & 0o777) === STATE_FILE_MODE &&
      Date.now() - stats.mtimeMs < SAME_STATE_RESTS_MS &&
      (await readFile(path, "utf8")) === stored
    );
  } catch {
    return false;
  }
}

/**
 * Takes the write that marks a prompt's text as delivered, so the caller makes it as its answer goes
 * out: a text marked before that and never shown would not come again in the session.
 */
export type HoldDeliveredMark = (mark: () => Promise<void>) => void;

/**
 * Replaces the state of one context, named as `readTerminalKnowledgeSession` names it; a state the
 * file already holds is not written. No lock is
 * held between a read and its write, and the last write wins. When that undoes a delivery's, a rule
 * is delivered twice. When it undoes an emptying, rules the model lost stay counted as delivered,
 * so an emptying is written as soon as the state is read (ADR-0989). A hook that changes a state it
 * read a while ago uses `mergeTerminalKnowledgeSession`.
 */
export async function writeTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  session: TerminalKnowledgeSession,
  subagentKey: string | null = null,
): Promise<void> {
  const directory = (await knowledgeDeliveryStateDirectory(root, true))!;
  const path = sessionFile(root, provider, providerSessionId, subagentKey);
  const stored = storedKnowledgeSession(session);
  if (await holdsState(path, stored)) return;
  await replaceFile(path, stored, { mode: STATE_FILE_MODE, syncDirectory: false });
  await prune(directory, path.slice(directory.length + 1));
}

/**
 * Writes only what changed between `before` and `after` into the state the file holds by now. The
 * provider runs the hooks of calls it makes at once beside each other, so a hook that wrote back the
 * whole state it read would take away the marks another made meanwhile.
 */
export async function mergeTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  changes: DeliveryChanges,
  subagentKey: string | null = null,
): Promise<void> {
  if (JSON.stringify(changes.before) === JSON.stringify(changes.after)) return;
  const current = await readTerminalKnowledgeSession(
    root,
    provider,
    providerSessionId,
    subagentKey,
  );
  await writeTerminalKnowledgeSession(
    root,
    provider,
    providerSessionId,
    withDeliveryChanges(current, changes),
    subagentKey,
  );
}
