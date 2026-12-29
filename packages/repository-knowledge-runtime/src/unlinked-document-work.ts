import { writerEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  everyUnlinkedDocument,
  lervoAsks,
  lervoCloses,
  lervoOpenRecord,
  nextUnlinked,
  partyGone,
  planItemId,
  readUnlinkedBacklog,
  UNLINKED_ASK_INTERVAL_MILLISECONDS,
  UNLINKED_RECORD_BATCH,
  UnlinkedBacklogUnreadableError,
  unlinkedAskDue,
  updateUnlinkedBacklog,
  withAsked,
  withoutReason,
  withoutSettled,
  type UnlinkedBacklog,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { LERVO_PARTY_EVENT_SCHEMA_VERSION, moveWork, readWorkLedger } from "./work-record-store.js";

/**
 * ADR-1108: gives the documents that were unlinked before anybody was asked to the agent that acts
 * for the owner, one record with one batch at a time, and closes that record once each document of
 * the batch is linked, retired, or has a reason to stand alone. A project without such an agent is
 * asked at its turn ends instead, which `takeUnlinkedForTurnEnd` does.
 */

/** The record's title, by which the project's open record is found again. */
export const UNLINKED_WORK_TITLE = "Give a batch of documents that no other document links a place";

const UNLINKED_DONE_WHEN =
  "Each document that `lervo knowledge unlinked` lists for this record is linked, retired, or has a reason to stand alone; Lervo closes this then";

function moved(move: WorkMove): string {
  if (!move.ok) throw Object.assign(new Error(move.code), { code: move.code });
  return move.itemId;
}

const failureCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unlinked_look_failed";
};

/**
 * One look, after the web of the main checkout at `root` was refreshed. `handler` names the owner's
 * delegate in a conversation that is still there, or null; it is asked only while a record
 * is open or a question is due. A look that fails is kept in the state, for health, and thrown.
 */
export async function moveUnlinkedDocumentWork(input: {
  readonly storage: ProjectStorage;
  readonly root: string;
  readonly handler: () => Promise<WorkAgent | null>;
  readonly now: Date;
}): Promise<void> {
  const { root, now } = input;
  try {
    const unlinked = everyUnlinkedDocument(root);
    const { backlog, unreadable } = await readUnlinkedBacklog(root);
    // A damaged state is lost, but this one may be whole: by it a record may be open or just asked.
    if (unreadable === "read_failed") throw new UnlinkedBacklogUnreadableError(unreadable);
    const next = await decided(input, unlinked, withoutSettled(root, backlog, unlinked, now));
    const { asked, askedAt, batch, route } = next;
    await updateUnlinkedBacklog(root, (current) => {
      // A reason kept or a turn end asked meanwhile stays.
      const settled = withoutSettled(root, current, unlinked, now);
      return settled === current && next === backlog && current.failure === null
        ? current
        : {
            ...settled,
            asked: { ...settled.asked, ...asked },
            askedAt: later(settled.askedAt, askedAt),
            batch,
            route,
            failure: null,
          };
    });
  } catch (error) {
    const failure = { code: failureCode(error), at: now.toISOString() };
    await updateUnlinkedBacklog(
      root,
      (current) => (current.failure?.code === failure.code ? current : { ...current, failure }),
      // The resident reports the failure thrown here, so a state that takes no note hides nothing.
    ).catch(() => undefined);
    throw error;
  }
}

const later = (left: string | null, right: string | null): string | null =>
  left === null || (right !== null && Date.parse(right) > Date.parse(left)) ? right : left;

async function decided(
  input: Parameters<typeof moveUnlinkedDocumentWork>[0],
  unlinked: readonly string[],
  backlog: UnlinkedBacklog,
): Promise<UnlinkedBacklog> {
  const { storage, now } = input;
  const due = unlinkedAskDue(backlog, now) && withoutReason(backlog, unlinked).length > 0;
  if (backlog.batch === null && backlog.route !== null && !due) return backlog;
  if (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) < LERVO_PARTY_EVENT_SCHEMA_VERSION
  )
    // Readers that do not know Lervo as a requester may still read this repository (ADR-0726).
    return toTurnEnd(backlog);
  const handler = await input.handler();
  // A project asked at its turn ends holds no record, so its ledger is not read.
  if (handler === null && backlog.route === "turn_end" && backlog.batch === null) return backlog;
  const ledger = readWorkLedger(storage);
  const open = lervoOpenRecord(ledger, UNLINKED_WORK_TITLE);
  if (open !== undefined) return heldBatch(input, ledger, open, handler, unlinked, backlog);
  if (handler === null || partyGone(ledger, handler)) return toTurnEnd(backlog);
  const ready: UnlinkedBacklog = { ...backlog, route: "record", batch: null };
  return due ? opened(input, ledger, handler, unlinked, ready) : ready;
}

const toTurnEnd = (backlog: UnlinkedBacklog): UnlinkedBacklog =>
  backlog.route === "turn_end" && backlog.batch === null
    ? backlog
    : { ...backlog, route: "turn_end", batch: null };

type Look = Parameters<typeof moveUnlinkedDocumentWork>[0];

/** Opens the record, hands it on, or sends it back, as `lervoAsks` decides; else keeps it as it is. */
function ask({ storage, now }: Look, ledger: WorkLedger, to: WorkAgent): string {
  const at = now.toISOString();
  const asks = (from: WorkLedger) =>
    lervoAsks(from, {
      itemId: planItemId(`unlinked_documents:${at}`),
      to,
      title: UNLINKED_WORK_TITLE,
      doneWhen: UNLINKED_DONE_WHEN,
      now: at,
      // A result needs time to land before the documents it did not settle go back.
      since: new Date(now.getTime() - UNLINKED_ASK_INTERVAL_MILLISECONDS).toISOString(),
    });
  const decision = asks(ledger);
  return decision.ok && decision.events.length === 0
    ? decision.itemId
    : moved(moveWork(storage, asks, { now: at }));
}

function opened(
  input: Look,
  ledger: WorkLedger,
  to: WorkAgent,
  unlinked: readonly string[],
  backlog: UnlinkedBacklog,
): UnlinkedBacklog {
  const paths = nextUnlinked(backlog, unlinked, UNLINKED_RECORD_BATCH);
  const itemId = ask(input, ledger, to);
  return { ...withAsked(backlog, paths, input.now), batch: { itemId, paths } };
}

/** The open record: closed when its batch is settled, else kept with somebody who can do it. */
function heldBatch(
  input: Look,
  ledger: WorkLedger,
  { itemId, worker }: WorkRecord,
  handler: WorkAgent | null,
  unlinked: readonly string[],
  backlog: UnlinkedBacklog,
): UnlinkedBacklog {
  const close = () =>
    moved(
      moveWork(input.storage, (latest) => lervoCloses(latest, UNLINKED_WORK_TITLE), {
        now: input.now.toISOString(),
      }),
    );
  // A record whose batch was lost with the state, or never written, asks about the next documents.
  const known = backlog.batch?.itemId === itemId ? backlog.batch : null;
  const batch = known ?? { itemId, paths: nextUnlinked(backlog, unlinked, UNLINKED_RECORD_BATCH) };
  const open = new Set(withoutReason(backlog, unlinked));
  if (!batch.paths.some((path) => open.has(path))) {
    close();
    return { ...backlog, route: "record", batch: null };
  }
  const to = partyGone(ledger, worker) ? handler : worker;
  if (to === null || partyGone(ledger, to)) {
    close();
    return toTurnEnd(backlog);
  }
  ask(input, ledger, to);
  return known === null
    ? { ...withAsked(backlog, batch.paths, input.now), route: "record", batch }
    : backlog;
}
