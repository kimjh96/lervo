// ADR-1108: the private state of the question about documents unlinked before anybody was asked: what
// was asked, which documents stand alone for a stated reason, and which batch is out.
import {
  DOCUMENT_FRESHNESS_SUSPICION_ROOT,
  keepDamagedSuspicionFile,
  readSuspicionFile,
  withSuspicionStoreLock,
  writeSuspicionFile,
  type SuspicionFileUnreadable,
} from "./document-freshness-suspicion-files.js";

export const UNLINKED_BACKLOG_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/unlinked.json`;

/** Who is asked: the owner's delegate by a record, or the next turn that changes a file here. */
export const UNLINKED_ROUTES = ["record", "turn_end"] as const;
export type UnlinkedRoute = (typeof UNLINKED_ROUTES)[number];

/** Why a document stands alone. */
export interface AloneReason {
  reason: string;
  at: string;
  /**
   * The documents that linked it in the main checkout when the reason was given, as they do while a
   * branch that took their link has not landed. Null when none did, or once the main checkout showed
   * it unlinked: from then on any link ends the reason.
   */
  linkedBy: string[] | null;
}

/** The documents an open record asks about. */
export interface UnlinkedBatch {
  itemId: string;
  paths: string[];
}

export interface UnlinkedBacklog {
  schemaVersion: 1;
  /** A document with a reason is not asked about. */
  alone: Record<string, AloneReason>;
  /** When each document was last asked about. */
  asked: Record<string, string>;
  /** Null until the resident first chose one. */
  route: UnlinkedRoute | null;
  batch: UnlinkedBatch | null;
  askedAt: string | null;
  /** Why the resident's last look could not finish; null once one did. */
  failure: { code: string; at: string } | null;
}

/** The code that health and the command show for a state that gave none. */
export const unlinkedUnreadCode = (reason: SuspicionFileUnreadable): string =>
  `unlinked_backlog_${reason}`;

/** The state could not be read, and why: now, or because it holds none. */
export class UnlinkedBacklogUnreadableError extends Error {
  readonly code = "unlinked_backlog_unreadable";

  constructor(reason: SuspicionFileUnreadable) {
    super(`The state of the unlinked documents could not be read (${reason}).`);
    this.name = "UnlinkedBacklogUnreadableError";
  }
}

const EMPTY: UnlinkedBacklog = {
  schemaVersion: 1,
  alone: {},
  asked: {},
  route: null,
  batch: null,
  askedAt: null,
  failure: null,
};

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const time = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

const texts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

function validBacklog(value: unknown): value is UnlinkedBacklog {
  if (!object(value) || value.schemaVersion !== 1 || !object(value.alone) || !object(value.asked))
    return false;
  const { alone, asked, route, batch, askedAt, failure } = value;
  return (
    Object.values(alone).every(
      (entry) =>
        object(entry) &&
        typeof entry.reason === "string" &&
        time(entry.at) &&
        (entry.linkedBy === null || texts(entry.linkedBy)),
    ) &&
    Object.values(asked).every(time) &&
    (route === null || UNLINKED_ROUTES.some((known) => known === route)) &&
    (batch === null || (object(batch) && typeof batch.itemId === "string" && texts(batch.paths))) &&
    (askedAt === null || time(askedAt)) &&
    (failure === null || (object(failure) && typeof failure.code === "string" && time(failure.at)))
  );
}

/** The state, empty before the first look. `unreadable` names a file that gave none. */
export async function readUnlinkedBacklog(
  root: string,
): Promise<{ backlog: UnlinkedBacklog; unreadable: SuspicionFileUnreadable | null }> {
  const read = await readSuspicionFile(root, UNLINKED_BACKLOG_PATH);
  if (read.status === "absent") return { backlog: EMPTY, unreadable: null };
  if (read.status === "unreadable") return { backlog: EMPTY, unreadable: read.reason };
  return validBacklog(read.value)
    ? { backlog: read.value, unreadable: null }
    : { backlog: EMPTY, unreadable: "content_invalid" };
}

/**
 * Replaces the state with `update(current)` under the store's lock and returns it. A file that could
 * not be read now may be whole, so the update fails; a damaged one is kept beside the new one.
 */
export async function updateUnlinkedBacklog(
  root: string,
  update: (backlog: UnlinkedBacklog) => UnlinkedBacklog,
): Promise<UnlinkedBacklog> {
  return withSuspicionStoreLock(root, async () => {
    const { backlog, unreadable } = await readUnlinkedBacklog(root);
    if (unreadable === "read_failed") throw new UnlinkedBacklogUnreadableError(unreadable);
    const next = update(backlog);
    if (next === backlog) return backlog;
    if (unreadable !== null) await keepDamagedSuspicionFile(root, UNLINKED_BACKLOG_PATH);
    await writeSuspicionFile(root, UNLINKED_BACKLOG_PATH, next);
    return next;
  });
}
