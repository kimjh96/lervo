// Where a provider session's knowledge delivery state is kept (ADR-0687, delivery, "Once per
// session"): one host-private database beside the session epochs (ADR-1217), a row by the session's
// digest, emptied when the provider's context no longer holds what was delivered, and bounded so a
// long-lived host never grows it. A subagent works in a context of its own, so it has a row of its
// own beside its session's (ADR-0941). The state itself is `terminal-knowledge-session-state.ts`, and
// its stored form `terminal-stored-knowledge-session.ts`.
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  MAXIMUM_DELIVERED,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  removeOldSessionRecordFiles,
  SESSION_RECORD_DATABASE_SUFFIX,
  useSessionRecords,
  type SessionRecordDatabase,
  type SessionRecordRow,
} from "@lervo/repository-knowledge-runtime";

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
 * Bytes a stored state has for each mark a context keeps: about 110 for the mark, twice that for the same
 * rule in the sets held until the last two emptyings, and the rest for the state's other lists.
 */
const BYTES_PER_MARK = 512;
/**
 * The most a stored state may hold. A larger one reads as empty, so all that its context was given
 * would come again: it grows with the marks a context keeps.
 */
const MAXIMUM_BYTES = MAXIMUM_DELIVERED * BYTES_PER_MARK;

/** The names of the files that releases before ADR-1217 kept each state in. */
const SESSION_FILE = /^[a-f0-9]{32}\.json$/u;
const SUBAGENT_FILE = /^([a-f0-9]{32})-([a-f0-9]{32})\.json$/u;
/**
 * States kept of each kind, so many short subagents never take a session's own state away. Past
 * `maximum` the longest unchanged go until `rest` are left.
 */
const KEPT_STATES = { maximum: 256, rest: 192 } as const;
type StateKind = "session" | "subagent";

/**
 * How long a state rests before the same content is written again. The longest unchanged go first,
 * so a session at work keeps its state young, while its tool calls do not each write it.
 */
const SAME_STATE_RESTS_MS = 60 * 60 * 1_000;
/** How long a hook waits for another process that writes the states, which takes milliseconds. */
const WRITER_WAIT_MS = 2_000;

/**
 * The states' database. One that cannot be used gives way to an empty one: each context then counts
 * as one that received nothing, so its rules come again.
 */
const statesIn = (directory: string): SessionRecordDatabase => ({
  path: resolve(directory, `states${SESSION_RECORD_DATABASE_SUFFIX}`),
  unusable: "replace",
});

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

/** The name of one context's state: its session's key, and the subagent's for one. */
function contextName(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  subagentKey: string | null,
): string {
  const session = knowledgeSessionKey(provider, providerSessionId);
  return subagentKey === null ? session : `${session}-${subagentKey}`;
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

/** The state a stored text holds; one that does not read, like none, received nothing. */
function stateOf(text: string | null): TerminalKnowledgeSession {
  if (text === null || Buffer.byteLength(text) > MAXIMUM_BYTES)
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  try {
    return parseKnowledgeSession(text);
  } catch {
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  }
}

/** The file an earlier release kept a state in; one that does not read has no text. */
interface EarlierFile {
  text: string | null;
}

/** The earlier release's file of a state; null when there is none. */
async function earlierFile(path: string): Promise<EarlierFile | null> {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stats === null) return null;
  if (!stats.isFile() || stats.size > MAXIMUM_BYTES) return { text: null };
  return { text: await readFile(path, "utf8").catch(() => null) };
}

/**
 * The state as its row and its file hold it. A file beside a row was written by a process of an
 * earlier release that did not see the row, or stayed when a process ended before it removed it.
 * Neither then tells what the context still holds, so it counts as one that received nothing; what
 * the file adds to the rest stays.
 */
function joinedState(
  row: SessionRecordRow | null,
  file: EarlierFile | null,
): TerminalKnowledgeSession {
  if (row === null || file === null) return stateOf(row?.content ?? file?.text ?? null);
  const joined = withDeliveryChanges(stateOf(row.content), {
    before: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
    after: stateOf(file.text),
  });
  return { ...joined, delivered: {} };
}

/**
 * The state of the session's own context, or of the subagent `subagentKey` names. A context never
 * seen, or one whose state does not parse, received nothing. A database that cannot be read throws,
 * as the knowledge store does, so the hook says the failure.
 */
export async function readTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  subagentKey: string | null = null,
): Promise<TerminalKnowledgeSession> {
  const directory = await knowledgeDeliveryStateDirectory(root, false);
  if (directory === null) return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  const name = contextName(provider, providerSessionId, subagentKey);
  const file = await earlierFile(resolve(directory, `${name}.json`));
  const row = await useSessionRecords(
    statesIn(directory),
    { write: false, waitMs: WRITER_WAIT_MS },
    (records) => records.read(name),
  );
  return joinedState(row, file);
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
  const prefix = `${session}-`;
  const rows = await useSessionRecords(
    statesIn(directory),
    { write: false, waitMs: WRITER_WAIT_MS },
    (records) => records.names(prefix),
  );
  const files = (await readdir(directory)).flatMap((name) => {
    const [, of, subagent] = SUBAGENT_FILE.exec(name) ?? [];
    return of === session && subagent !== undefined ? [subagent] : [];
  });
  return [...new Set([...rows.map((name) => name.slice(prefix.length)), ...files])];
}

/**
 * Changes one context's state in one transaction: `change` gets what it holds by then. A state that
 * is there already is not written again until it has rested.
 */
async function changeState(
  root: string,
  context: readonly [TerminalIntegrationProvider, string, string | null],
  now: Date,
  change: (current: () => TerminalKnowledgeSession) => TerminalKnowledgeSession,
): Promise<void> {
  const directory = (await knowledgeDeliveryStateDirectory(root, true))!;
  const name = contextName(...context);
  const kind: StateKind = context[2] === null ? "session" : "subagent";
  const path = resolve(directory, `${name}.json`);
  const file = await earlierFile(path);
  const changedAt = now.getTime();
  const added = await useSessionRecords(
    statesIn(directory),
    { write: true, waitMs: WRITER_WAIT_MS },
    (records) => {
      const row = records.read(name);
      const content = storedKnowledgeSession(change(() => joinedState(row, file)));
      if (row?.content === content && changedAt - row.changedAt < SAME_STATE_RESTS_MS) return false;
      records.write({ name, kind, content, changedAt });
      if (row === null) records.bound(kind, KEPT_STATES, name);
      return row === null;
    },
  );
  // The row holds the state from here on. A file that came after the look is joined at the next one.
  if (file !== null) await rm(path, { force: true });
  if (!added) return;
  const relative = SEGMENTS.join("/");
  for (const names of [SESSION_FILE, SUBAGENT_FILE])
    await removeOldSessionRecordFiles(root, relative, names, now);
}

/**
 * Takes the write that marks a prompt's text as delivered, so the caller makes it as its answer goes
 * out: a text marked before that and never shown would not come again in the session.
 */
export type HoldDeliveredMark = (mark: () => Promise<void>) => void;

/**
 * Replaces the state of one context, named as `readTerminalKnowledgeSession` names it, whatever it
 * holds by now: the last write wins. When that undoes a delivery's, a rule is delivered twice. When
 * it undoes an emptying, rules the model lost stay counted as delivered, so an emptying is written
 * as soon as the state is read (ADR-0989). A hook that changes a state it read a while ago uses
 * `mergeTerminalKnowledgeSession`.
 */
export function writeTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  session: TerminalKnowledgeSession,
  now: Date,
  subagentKey: string | null = null,
): Promise<void> {
  return changeState(root, [provider, providerSessionId, subagentKey], now, () => session);
}

/**
 * Writes only what changed between `before` and `after` into what the state holds by now, which no
 * other hook can change in between. The provider runs the hooks of calls it makes at once beside
 * each other, so a hook that wrote back the whole state it read would take away the marks another
 * made meanwhile.
 */
export async function mergeTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  changes: DeliveryChanges,
  now: Date,
  subagentKey: string | null = null,
): Promise<void> {
  if (JSON.stringify(changes.before) === JSON.stringify(changes.after)) return;
  await changeState(root, [provider, providerSessionId, subagentKey], now, (current) =>
    withDeliveryChanges(current(), changes),
  );
}
