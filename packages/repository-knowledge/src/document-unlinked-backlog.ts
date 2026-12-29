// ADR-1108: the documents that were unlinked before anybody was asked about them. The resident says
// where the question goes, a record or a turn end, and this state says what was asked, which
// documents stand alone for a stated reason, and which batch is out.
import { resolve } from "node:path";

import {
  DOCUMENT_FRESHNESS_SUSPICION_ROOT,
  keepDamagedSuspicionFile,
  readSuspicionFile,
  withSuspicionStoreLock,
  writeSuspicionFile,
  type SuspicionFileUnreadable,
} from "./document-freshness-suspicion-files.js";
import { everyUnlinked, linkedAmong } from "./link-web-store.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";
import { RELATION_WEB_STATE_PATH } from "./relation-web-store.js";

export const UNLINKED_BACKLOG_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/unlinked.json`;
/** One batch costs an agent a bounded read; a record is a turn of its own, a turn end is not. */
export const UNLINKED_RECORD_BATCH = 8;
export const UNLINKED_TURN_END_BATCH = 4;
/** The least time between two questions of one project, by either route. */
export const UNLINKED_ASK_INTERVAL_MILLISECONDS = 24 * 60 * 60_000;
/** How long a reason stays for a document the main checkout does not hold, such as a branch's. */
const REASON_WITHOUT_DOCUMENT_MILLISECONDS = 30 * 24 * 60 * 60_000;
export const MAXIMUM_ALONE_REASON_LENGTH = 240;

/** Who is asked: the owner's delegate by a record, or the next turn that changes a file here. */
export type UnlinkedRoute = "record" | "turn_end";

/** The documents an open record asks about. */
export interface UnlinkedBatch {
  itemId: string;
  paths: string[];
}

export interface UnlinkedBacklog {
  schemaVersion: 1;
  /** Why each document stands alone; one with a reason is not asked about. */
  alone: Record<string, { reason: string; at: string }>;
  /** When each document was last asked about. */
  asked: Record<string, string>;
  /** Null until the resident first chose one. */
  route: UnlinkedRoute | null;
  batch: UnlinkedBatch | null;
  askedAt: string | null;
  /** Why the resident's last look could not finish; null once one did. */
  failure: { code: string; at: string } | null;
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

function validBacklog(value: unknown): value is UnlinkedBacklog {
  if (!object(value) || value.schemaVersion !== 1 || !object(value.alone) || !object(value.asked))
    return false;
  const { alone, asked, route, batch, askedAt, failure } = value;
  return (
    Object.values(alone).every(
      (entry) => object(entry) && typeof entry.reason === "string" && time(entry.at),
    ) &&
    Object.values(asked).every(time) &&
    (route === null || route === "record" || route === "turn_end") &&
    (batch === null ||
      (object(batch) &&
        typeof batch.itemId === "string" &&
        Array.isArray(batch.paths) &&
        batch.paths.every((path) => typeof path === "string"))) &&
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
    if (unreadable === "read_failed")
      throw Object.assign(new Error("The unlinked documents' state could not be read."), {
        code: "unlinked_backlog_unreadable",
      });
    const next = update(backlog);
    if (next === backlog) return backlog;
    if (unreadable !== null) await keepDamagedSuspicionFile(root, UNLINKED_BACKLOG_PATH);
    await writeSuspicionFile(root, UNLINKED_BACKLOG_PATH, next);
    return next;
  });
}

/** Every unlinked document of the checkout, by its stored web. No web is no answer, so it throws. */
export function everyUnlinkedDocument(root: string): string[] {
  const found = readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), everyUnlinked);
  if (found === null) throw new Error("The stored relation web could not be read.");
  return found;
}

/** Whether a question may go out now: the last one is a day old, or its time tells no age. */
export function unlinkedAskDue({ askedAt }: UnlinkedBacklog, now: Date): boolean {
  if (askedAt === null) return true;
  const age = now.getTime() - Date.parse(askedAt);
  return age < 0 || age >= UNLINKED_ASK_INTERVAL_MILLISECONDS;
}

/** Those of `unlinked` that nobody gave a reason for. */
export const withoutReason = (
  { alone }: Pick<UnlinkedBacklog, "alone">,
  unlinked: readonly string[],
): string[] => unlinked.filter((path) => !Object.hasOwn(alone, path));

/** The next documents to ask about: those never asked about first, then the longest ago. */
export function nextUnlinked(
  backlog: UnlinkedBacklog,
  unlinked: readonly string[],
  limit: number,
): string[] {
  const askedAt = (path: string) =>
    Object.hasOwn(backlog.asked, path) ? Date.parse(backlog.asked[path]!) : 0;
  return withoutReason(backlog, unlinked)
    .sort((left, right) => askedAt(left) - askedAt(right) || (left < right ? -1 : 1))
    .slice(0, limit);
}

/** The state once `paths` were asked about at `now`. */
export function withAsked(
  backlog: UnlinkedBacklog,
  paths: readonly string[],
  now: Date,
): UnlinkedBacklog {
  const at = now.toISOString();
  return {
    ...backlog,
    asked: { ...backlog.asked, ...Object.fromEntries(paths.map((path) => [path, at])) },
    askedAt: at,
  };
}

/**
 * The state without what no longer counts, by the web of the checkout at `root`: when a document was
 * asked about, once it is not unlinked, and why it stood alone, once something links it. A reason for
 * a document this checkout does not hold may come from a branch, so it stays for 30 days.
 */
export function withoutSettled(
  root: string,
  backlog: UnlinkedBacklog,
  unlinked: readonly string[],
  now: Date,
): UnlinkedBacklog {
  const still = new Set(unlinked);
  const reasons = Object.entries(backlog.alone);
  const linked = readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), (database) =>
    linkedAmong(database, Object.keys(backlog.alone)),
  );
  if (linked === null) throw new Error("The stored relation web could not be read.");
  const settled = new Set(linked);
  const alone = reasons.filter(
    ([path, { at }]) =>
      still.has(path) ||
      (!settled.has(path) && now.getTime() - Date.parse(at) < REASON_WITHOUT_DOCUMENT_MILLISECONDS),
  );
  const asked = Object.entries(backlog.asked).filter(([path]) => still.has(path));
  if (alone.length === reasons.length && asked.length === Object.keys(backlog.asked).length)
    return backlog;
  return { ...backlog, alone: Object.fromEntries(alone), asked: Object.fromEntries(asked) };
}

/** Keeps why the document at `path` stands alone. */
export const keepDocumentAlone = (
  root: string,
  path: string,
  reason: string,
  now: Date,
): Promise<UnlinkedBacklog> =>
  updateUnlinkedBacklog(root, (backlog) => ({
    ...backlog,
    alone: { ...backlog.alone, [path]: { reason, at: now.toISOString() } },
  }));

/**
 * Takes the documents a turn end asks about, and marks them asked so that no other turn asks today.
 * None when the project's question goes to a record, one went out within a day, or the turn's own
 * notice already names them. A document counts when it is unlinked both in the main checkout, at
 * `stateRoot`, and at `root`, where the turn worked: a branch may be behind a link that landed.
 */
export async function takeUnlinkedForTurnEnd(input: {
  root: string;
  stateRoot: string;
  /** What the turn's own notice names. */
  named: readonly string[];
  now: Date;
}): Promise<string[]> {
  const may = (backlog: UnlinkedBacklog) =>
    backlog.route === "turn_end" && unlinkedAskDue(backlog, input.now);
  // Most turn ends stop here, without the lock.
  if (!may((await readUnlinkedBacklog(input.stateRoot)).backlog)) return [];
  let taken: string[] = [];
  await updateUnlinkedBacklog(input.stateRoot, (backlog) => {
    if (!may(backlog)) return backlog;
    const named = new Set(input.named);
    const here = new Set(everyUnlinkedDocument(input.root));
    const others = everyUnlinkedDocument(input.stateRoot).filter(
      (path) => here.has(path) && !named.has(path),
    );
    taken = nextUnlinked(backlog, others, UNLINKED_TURN_END_BATCH);
    return taken.length === 0 ? backlog : withAsked(backlog, taken, input.now);
  });
  return taken;
}

/** Where the unlinked documents of a checkout stand, for health. */
export type UnlinkedStanding =
  | {
      /** Unlinked documents with a stated reason. */
      aloneCount: number;
      route: UnlinkedRoute | null;
      /** The open record and how many documents of its batch are still open. */
      batch: { itemId: string; count: number } | null;
      failure: string | null;
    }
  | { unknown: string };

export async function unlinkedStanding(root: string): Promise<UnlinkedStanding> {
  const { backlog, unreadable } = await readUnlinkedBacklog(root);
  if (unreadable !== null) return { unknown: `unlinked_backlog_${unreadable}` };
  const unlinked = everyUnlinkedDocument(root);
  const open = withoutReason(backlog, unlinked);
  const { batch, route, failure } = backlog;
  return {
    aloneCount: unlinked.length - open.length,
    route,
    batch:
      batch === null
        ? null
        : { itemId: batch.itemId, count: open.filter((path) => batch.paths.includes(path)).length },
    failure: failure?.code ?? null,
  };
}
