// What a backed `@Name` in an agent's message goes with (work records, "A name that shows a
// hand-over"): the record of the change the sender's turn made that reached the named agent, as
// that change left it and as it stands now. `work.read` answers it for the ADE's popover. It reads
// only, from the same events the room writes.
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  type WorkChange,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";
import type { WorkReadResult } from "@lervo/session-host-contract";

import { hostedLaunchRecordsPath, roomSessionRecords } from "./hosted-launch-records.js";
import { loadRoomContext } from "./room-context.js";

type Work = NonNullable<WorkReadResult["work"]>;

/** Events read per page, newest first, while the change is looked for. */
const PAGE = 500;
/** The most pages read: a change further back is not looked for, and the kind is not known. */
const PAGES = 40;

const ITEM = /^pli_[a-f0-9]{24}$/u;
const AGENT = /^agt_[A-Za-z0-9_-]{1,64}$/u;
const WORKSPACE = /^wsp_[a-f0-9]{24}$/u;

const agentOf = (party: WorkParty): string | null =>
  party.kind === "agent" ? party.agentId : null;

/** What the sender's change was, as the popover names it. */
function kindOf(change: WorkChange, ledger: WorkLedger): Pick<Work, "kind" | "commit"> {
  const { record, cause } = change;
  const commit = record.result?.commit ?? null;
  switch (cause) {
    case "assigned": {
      const reviewed = record.reviews === null ? undefined : ledger.records.get(record.reviews);
      return record.reviews === null
        ? { kind: "new_work", commit: null }
        : { kind: "review", commit: reviewed?.result?.commit ?? null };
    }
    case "done":
      if (record.result?.verdict === "approve") return { kind: "approved", commit };
      if (record.result?.verdict === "problem") return { kind: "sent_back", commit };
      return { kind: "done", commit };
    case "problem":
      return { kind: "sent_back", commit };
    case "returned":
      return { kind: "sent_back", commit: record.sentBack?.commit ?? commit };
    case "asked":
      return { kind: "question", commit: null };
    case "answered":
      return { kind: "answer", commit: null };
    case "handed":
      return { kind: "handed", commit: null };
    default:
      return { kind: "other", commit: null };
  }
}

/** How the record stands now, for the agent the name called. */
function statusOf(
  kind: Work["kind"],
  record: WorkRecord,
  to: string,
): Pick<Work, "status" | "statusAgentId" | "statusCommit"> {
  const none = { statusAgentId: null, statusCommit: null };
  if (record.state === "cancelled" || record.state === "aside")
    return { status: "dropped", ...none };
  if (kind === "new_work" || kind === "review") {
    if (record.state === "open")
      return { status: "open", statusAgentId: agentOf(record.with), statusCommit: null };
    const verdict = record.result?.verdict ?? null;
    if (verdict === "approve") return { status: "approved", ...none };
    if (verdict === "problem") return { status: "sent_back", ...none };
    return { status: "done", statusAgentId: null, statusCommit: record.result?.commit ?? null };
  }
  const waits = record.state === "open" && agentOf(record.with) === to;
  if (kind === "question")
    return waits && record.question
      ? { status: "waits", statusAgentId: to, statusCommit: null }
      : { status: "answered", ...none };
  return waits
    ? { status: "waits", statusAgentId: to, statusCommit: null }
    : { status: "taken", ...none };
}

/**
 * The newest change of `itemId` that `from` made at or before `at`: the change of the turn whose
 * `work_mentions` line came at `at`. Null when none is found in the pages read.
 */
export function changeOf(
  storage: Pick<ProjectStorage, "events">,
  itemId: string,
  from: string,
  at: string,
): WorkChange | null {
  const newest = storage.events.listNewestFirst?.bind(storage.events);
  // A store that cannot list newest first is not read through: the kind stays unknown.
  if (newest === undefined) return null;
  let beforeSeq: number | undefined;
  for (let page = 0; page < PAGES; page += 1) {
    const events = newest({
      types: ["plan.work.changed"],
      limit: PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    for (const event of events) {
      const change = event.payload as unknown as WorkChange;
      if (change.record?.itemId !== itemId || agentOf(change.by) !== from) continue;
      if ((change.occurredAt ?? event.occurredAt) <= at) return change;
    }
    if (events.length < PAGE) return null;
    beforeSeq = events.at(-1)!.seq;
  }
  return null;
}

/** The work a backed name went with, from the repository's records. */
export function workOf(
  storage: Pick<ProjectStorage, "events">,
  request: { itemId: string; from: string; to: string; at: string },
): Work | null {
  const ledger = readWorkLedger(storage);
  const record = ledger.records.get(request.itemId);
  if (record === undefined) return null;
  const change = changeOf(storage, request.itemId, request.from, request.at);
  const made = change === null ? { kind: "other" as const, commit: null } : kindOf(change, ledger);
  const asked = made.kind === "new_work" || made.kind === "review";
  return {
    itemId: record.itemId,
    fromAgentId: request.from,
    toAgentId: request.to,
    title: record.title,
    doneWhen: asked ? record.doneWhen : null,
    ...made,
    ...statusOf(made.kind, record, request.to),
  };
}

const text = (value: unknown, pattern: RegExp): string | null =>
  typeof value === "string" && pattern.test(value) ? value : null;

/**
 * `work.read`: the work a backed `@Name` went with, in the conversation's repository, or null
 * when the arguments, the conversation, or the record cannot be found.
 */
export async function readWork(arguments_: Record<string, unknown>): Promise<WorkReadResult> {
  const workspaceId = text(arguments_.workspaceId, WORKSPACE);
  const itemId = text(arguments_.itemId, ITEM);
  const from = text(arguments_.fromAgentId, AGENT);
  const to = text(arguments_.toAgentId, AGENT);
  const at = typeof arguments_.at === "string" ? arguments_.at : null;
  if (workspaceId === null || itemId === null || from === null || to === null || at === null)
    return { work: null };
  const [session] = await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId);
  const root =
    session === undefined ? undefined : (await loadRoomContext(session.sessionId))?.repositoryRoot;
  if (root === undefined) return { work: null };
  const storage = await openProjectStorage(root);
  try {
    return { work: workOf(storage, { itemId, from, to, at }) };
  } finally {
    await storage.close();
  }
}
