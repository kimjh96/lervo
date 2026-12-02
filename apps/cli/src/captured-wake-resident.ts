// The core-link resident's ports for the wake of a captured commitment's holder (ADR-0696): the
// look at a repository's captured commitments and its wake records, the wake's record and its
// delivery's confirmation, the owner's attention record, and the capture queue's watch. Delivery and whether a holder's turn runs come
// from the room link (`capturedWakeOver`).
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { createAnchorChecker } from "@lervo/repository-knowledge";
import {
  AGENT_MEMORY_QUEUE,
  CAPTURED_WAKE_WINDOW_MS,
  capturedWakes,
  createAgentMemoryEvidenceCheck,
  createAnchorProbes,
  readPlanLedger,
  wakeKey,
  watchFiles,
} from "@lervo/repository-knowledge-runtime";
import type { ProjectStorage } from "@lervo/project-storage";

import {
  appendCommitmentEvents,
  pendingCommitmentEvents,
  recordCommitmentGateEvent,
  recordPendingCommitmentGateEvents,
} from "./agent-commitment-events.js";
import { noteCapturedWakeMiss } from "./captured-wake-attention.js";
import type { CapturedWakeCheck, CapturedWakePorts } from "./captured-wake.js";
import type { EventResumePorts } from "./event-resume.js";

/** The most records of each kind, wakes and their deliveries, one look reads, newest first. */
export const WOKEN_RECORDS = 1_000;

/** The wakes recorded, each with its `deliveryId`, and the delivery IDs confirmed. */
export interface WakeRecords {
  /** Each recorded wake's `deliveryId`, by `wakeKey`. */
  readonly recorded: ReadonlyMap<string, string>;
  /** The keys of recorded wakes whose delivery a record, or the pending marker, confirms. */
  readonly confirmed: ReadonlySet<string>;
}

type Payload = { itemId?: unknown; contentHash?: unknown; deliveryId?: unknown };

/** The newest records of `type`, or null when a full read may have missed one inside the window. */
function newest(
  events: ProjectStorage["events"],
  type: string,
  now: Date,
): readonly { payload: unknown }[] | null {
  const types = [type];
  const records =
    events.listNewestFirst?.({ types, limit: WOKEN_RECORDS }) ??
    events.list({ types }).slice(-WOKEN_RECORDS).reverse();
  const oldest = (records.at(-1)?.payload as { occurredAt?: unknown } | undefined)?.occurredAt;
  const full =
    records.length >= WOKEN_RECORDS &&
    (typeof oldest !== "string" || now.getTime() - Date.parse(oldest) < CAPTURED_WAKE_WINDOW_MS);
  return full ? null : records;
}

/**
 * The wake records, or null when a bounded read may have missed one: it is full and its oldest
 * record is still inside the window a captured version wakes in. A delivery confirmation that
 * waits in the pending marker (`pending`) counts as recorded.
 */
export function wakeRecords(
  project: Pick<ProjectStorage, "events">,
  pending: readonly { type: string; payload: unknown }[],
  now: Date,
): WakeRecords | null {
  const woken = newest(project.events, "agent.commitment.woken", now);
  const delivered = newest(project.events, "agent.commitment.wake_delivered", now);
  if (woken === null || delivered === null) return null;
  const deliveries = new Set<unknown>(
    [
      ...delivered,
      ...pending.filter((event) => event.type === "agent.commitment.wake_delivered"),
    ].map(({ payload }) => (payload as Payload).deliveryId),
  );
  const recorded = new Map<string, string>();
  const confirmed = new Set<string>();
  for (const { payload } of woken) {
    const { itemId, contentHash, deliveryId } = payload as Payload;
    if (typeof itemId !== "string" || typeof contentHash !== "string") continue;
    if (typeof deliveryId !== "string") continue;
    const key = wakeKey({ itemId, contentHash });
    if (recorded.has(key)) continue;
    recorded.set(key, deliveryId);
    if (deliveries.has(deliveryId)) confirmed.add(key);
  }
  return { recorded, confirmed };
}

/**
 * One repository's look: the captured commitments whose holders wake, and the recorded wakes no
 * delivery confirmed, which are delivered again under their recorded ID. Each one's own close is
 * read first through the anchor check, as at the gate. Confirmations an earlier round left in the
 * pending marker are recorded first, and counted even when they still wait there.
 */
export async function capturedWakeCheck(root: string, now: Date): Promise<CapturedWakeCheck> {
  await recordPendingCommitmentGateEvents(root).catch(() => undefined);
  const pending = await pendingCommitmentEvents(root).catch(() => []);
  const storage = await openKnowledgeStoreStorage(root);
  const project = await openProjectStorage(root).catch(async (error: unknown) => {
    await storage.close();
    throw error;
  });
  try {
    let records: WakeRecords | null;
    try {
      records = wakeRecords(project, pending, now);
    } catch {
      records = null;
    }
    if (records === null) return { status: "unreadable", reason: "records_unreadable" };
    const readLedger = () => readPlanLedger(project);
    const wakes = await capturedWakes(
      storage,
      { confirmed: records.confirmed, recorded: new Set(records.recorded.keys()) },
      now,
      {
        checkAnchors: createAnchorChecker({
          probes: createAnchorProbes({ repositoryRoot: root, readPlanLedger: readLedger }),
        }),
        checkEvidence: createAgentMemoryEvidenceCheck({
          repositoryRoot: root,
          readPlanLedger: readLedger,
        }),
      },
    );
    if (wakes.status === "unreadable") return { status: "unreadable", reason: "store_unreadable" };
    if (wakes.status === "off" || wakes.waking.length === 0) return { status: "idle" };
    const recorded = records.recorded;
    return {
      status: "checked",
      waking: wakes.waking.filter((commitment) => !recorded.has(wakeKey(commitment))),
      undelivered: wakes.waking.flatMap((commitment) => {
        const deliveryId = recorded.get(wakeKey(commitment));
        return deliveryId === undefined ? [] : [{ commitment, deliveryId }];
      }),
    };
  } finally {
    await project.close();
    await storage.close();
  }
}

/** Whether turns of the repository still wait for capture. */
async function queued(root: string): Promise<boolean> {
  try {
    return (await readdir(resolve(root, AGENT_MEMORY_QUEUE))).some((name) =>
      name.endsWith(".json"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function residentCapturedWake(
  ports: Pick<EventResumePorts, "repositories" | "repositoryOf" | "report" | "schedule" | "newId">,
): Omit<CapturedWakePorts, "deliver" | "running"> {
  return {
    repositories: ports.repositories,
    repositoryOf: ports.repositoryOf,
    check: capturedWakeCheck,
    record: async (root, payload) =>
      appendCommitmentEvents(root, [{ type: "agent.commitment.woken", payload }]),
    // A confirmation the store cannot take waits in the pending marker, which a look counts.
    confirm: (root, payload) =>
      recordCommitmentGateEvent(root, { type: "agent.commitment.wake_delivered", payload }),
    noteMiss: noteCapturedWakeMiss,
    watchQueue: (root, changed, failed) => {
      const watch = watchFiles([], changed, failed, [resolve(root, AGENT_MEMORY_QUEUE)]);
      if (watch.unwatched.length === 0) return () => watch.stop();
      watch.stop();
      return null;
    },
    queued,
    report: (root, message) => ports.report(root, `captured wake: ${message}`),
    schedule: ports.schedule,
    newId: ports.newId,
    now: () => new Date(),
  };
}
