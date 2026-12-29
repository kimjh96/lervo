// ADR-1108: the documents that were unlinked before anybody was asked about them. The resident says
// where the question goes, a record or a turn end; this module decides which documents are asked
// about, and when.
import { resolve } from "node:path";

import {
  readUnlinkedBacklog,
  UnlinkedBacklogUnreadableError,
  unlinkedUnreadCode,
  updateUnlinkedBacklog,
  type AloneReason,
  type UnlinkedBacklog,
  type UnlinkedRoute,
} from "./document-unlinked-backlog-store.js";
import { everyUnlinked, linkersAmong } from "./link-web-store.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";
import { RELATION_WEB_STATE_PATH } from "./relation-web-store.js";

/** One batch costs an agent a bounded read; a record is a turn of its own, a turn end is not. */
export const UNLINKED_RECORD_BATCH = 8;
export const UNLINKED_TURN_END_BATCH = 4;
/** The least time between two questions of one project, by either route. */
export const UNLINKED_ASK_INTERVAL_MILLISECONDS = 24 * 60 * 60_000;
/** How long a reason that a branch gave waits for the main checkout to show what the branch did. */
const REASON_WITHOUT_LANDING_MILLISECONDS = 30 * 24 * 60 * 60_000;
export const MAXIMUM_ALONE_REASON_LENGTH = 240;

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

/** The documents that link each of `paths` in the checkout at `root`, by its stored web. */
function linkersOf(root: string, paths: readonly string[]): Map<string, string[]> {
  const found = readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), (database) =>
    linkersAmong(database, paths),
  );
  if (found === null) throw new Error("The stored relation web could not be read.");
  return found;
}

/**
 * The state without what no longer counts, by the web of the main checkout at `root`: when a document
 * was asked about, once it is not unlinked, and why it stood alone, once another document links it
 * than those that did when the reason was given. A reason that a branch gave, for a document the main
 * checkout does not hold or still links, waits 30 days for the branch to land.
 */
export function withoutSettled(
  root: string,
  backlog: UnlinkedBacklog,
  unlinked: readonly string[],
  now: Date,
): UnlinkedBacklog {
  const still = new Set(unlinked);
  const reasons = Object.entries(backlog.alone);
  const linkers = linkersOf(root, Object.keys(backlog.alone));
  const standing = ([path, entry]: [string, AloneReason]): [string, AloneReason][] => {
    if (still.has(path))
      return [[path, entry.linkedBy === null ? entry : { ...entry, linkedBy: null }]];
    const by = linkers.get(path);
    const { linkedBy } = entry;
    if (
      by !== undefined &&
      (linkedBy === null || by.some((document) => !linkedBy.includes(document)))
    )
      return [];
    return now.getTime() - Date.parse(entry.at) < REASON_WITHOUT_LANDING_MILLISECONDS
      ? [[path, entry]]
      : [];
  };
  const alone = reasons.flatMap(standing);
  const asked = Object.entries(backlog.asked).filter(([path]) => still.has(path));
  if (
    alone.length === reasons.length &&
    alone.every(([, entry], index) => entry === reasons[index]![1]) &&
    asked.length === Object.keys(backlog.asked).length
  )
    return backlog;
  return { ...backlog, alone: Object.fromEntries(alone), asked: Object.fromEntries(asked) };
}

/** Keeps why the document at `path` stands alone, in the state of the main checkout at `root`. */
export const keepDocumentAlone = (
  root: string,
  path: string,
  reason: string,
  now: Date,
): Promise<UnlinkedBacklog> =>
  updateUnlinkedBacklog(root, (backlog) => {
    const linkedBy = linkersOf(root, [path]).get(path) ?? null;
    return {
      ...backlog,
      alone: { ...backlog.alone, [path]: { reason, at: now.toISOString(), linkedBy } },
    };
  });

/**
 * Takes the documents a turn end asks about, and marks them asked so that no other turn asks today.
 * None when the project's question goes to a record, one went out within a day, or the turn's own
 * notice already names them. A document counts when it is unlinked both in the main checkout, at
 * `stateRoot`, and at `root`, where the turn worked: a branch may be behind a link that landed. A
 * state or a web that cannot be read throws, and marks nothing as asked.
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
  const { backlog: before, unreadable } = await readUnlinkedBacklog(input.stateRoot);
  if (unreadable !== null) throw new UnlinkedBacklogUnreadableError(unreadable);
  if (!may(before)) return [];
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
  if (unreadable !== null) return { unknown: unlinkedUnreadCode(unreadable) };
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
