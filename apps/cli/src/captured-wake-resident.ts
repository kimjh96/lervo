// The core-link resident's ports for the wake of a captured commitment's holder (ADR-0696): the
// look at a repository's captured commitments and its wake records, the wake's record, the owner's
// attention record, and the capture queue's watch. Delivery and whether a holder's turn runs come
// from the room link (`capturedWakeOver`).
import { randomUUID } from "node:crypto";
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
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  appendCommitmentEvents,
  readPendingCommitmentGateEvents,
  type CommitmentGateEvent,
} from "./agent-commitment-events.js";
import { noteCapturedWakeMiss } from "./captured-wake-attention.js";
import { noteCommitmentDeliveryFailures } from "./commitment-delivery-attention.js";
import type { CapturedWakeCheck, CapturedWakePorts } from "./captured-wake.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { loadRoomContext } from "./room-context.js";

/** The most wake records one look reads, newest first. */
export const WOKEN_RECORDS = 1_000;

/**
 * The versions already woken, by item and version, or null when the bounded read may have missed
 * one: it is full and its oldest record is still inside the window a captured version wakes in.
 */
export function wokenIn(project: Pick<ProjectStorage, "events">, now: Date): Set<string> | null {
  const events = project.events;
  const types = ["agent.commitment.woken"];
  const records =
    events.listNewestFirst?.({ types, limit: WOKEN_RECORDS }) ??
    events.list({ types }).slice(-WOKEN_RECORDS).reverse();
  const woken = new Set<string>();
  for (const { payload } of records) {
    const { itemId, contentHash } = payload as { itemId?: unknown; contentHash?: unknown };
    if (typeof itemId === "string" && typeof contentHash === "string")
      woken.add(wakeKey({ itemId, contentHash }));
  }
  const oldest = (records.at(-1)?.payload as { occurredAt?: unknown } | undefined)?.occurredAt;
  const full =
    records.length >= WOKEN_RECORDS &&
    (typeof oldest !== "string" || now.getTime() - Date.parse(oldest) < CAPTURED_WAKE_WINDOW_MS);
  return full ? null : woken;
}

/**
 * The latest time a turn's gate ended `unfinished` naming each item, in the store or among the
 * gate events that still wait in the marker (`pending`), or null when the bounded read may have
 * missed one: it is full and its oldest record is still inside the window.
 */
export function unfinishedIn(
  project: Pick<ProjectStorage, "events">,
  now: Date,
  pending: readonly CommitmentGateEvent[],
): Map<string, number> | null {
  const events = project.events;
  const types = ["agent.commitment.unfinished"];
  const records =
    events.listNewestFirst?.({ types, limit: WOKEN_RECORDS }) ??
    events.list({ types }).slice(-WOKEN_RECORDS).reverse();
  const waiting = pending.filter((event) => types.includes(event.type));
  const ended = new Map<string, number>();
  for (const { payload } of [...records, ...waiting]) {
    const { itemIds, occurredAt } = payload as { itemIds?: unknown; occurredAt?: unknown };
    const at = typeof occurredAt === "string" ? Date.parse(occurredAt) : Number.NaN;
    if (!Array.isArray(itemIds) || !Number.isFinite(at)) continue;
    for (const itemId of itemIds)
      if (typeof itemId === "string") ended.set(itemId, Math.max(ended.get(itemId) ?? 0, at));
  }
  const oldest = (records.at(-1)?.payload as { occurredAt?: unknown } | undefined)?.occurredAt;
  const full =
    records.length >= WOKEN_RECORDS &&
    (typeof oldest !== "string" || now.getTime() - Date.parse(oldest) < CAPTURED_WAKE_WINDOW_MS);
  return full ? null : ended;
}

/**
 * One repository's look: the captured commitments whose holders wake, each one's own close read
 * first through the anchor check, as at the gate. An item a turn's gate ended `unfinished` wakes
 * no one until a later version leaves the actionable state.
 */
export async function capturedWakeCheck(root: string, now: Date): Promise<CapturedWakeCheck> {
  // The marker is read before the store: a gate records its events in the store before it clears
  // the marker, so an event that moves between the two reads is still seen in one of them.
  const pending = await readPendingCommitmentGateEvents(root);
  // CLI 0.80.0's record of resumes it could not deliver; those commitments wake here now.
  await noteCommitmentDeliveryFailures(root, "event_resume", [], now);
  if (pending === null) return { status: "unreadable", reason: "records_unreadable" };
  const storage = await openKnowledgeStoreStorage(root);
  const project = await openProjectStorage(root).catch(async (error: unknown) => {
    await storage.close();
    throw error;
  });
  try {
    let woken: Set<string> | null;
    let unfinished: Map<string, number> | null;
    try {
      woken = wokenIn(project, now);
      unfinished = unfinishedIn(project, now, pending);
    } catch {
      woken = null;
      unfinished = null;
    }
    if (woken === null || unfinished === null)
      return { status: "unreadable", reason: "records_unreadable" };
    const readLedger = () => readPlanLedger(project);
    const wakes = await capturedWakes(
      storage,
      woken,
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
      unfinished,
    );
    if (wakes.status === "unreadable") return { status: "unreadable", reason: "store_unreadable" };
    if (wakes.status === "off" || wakes.waking.length === 0) return { status: "idle" };
    return { status: "checked", waking: wakes.waking };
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
  environment: NodeJS.ProcessEnv = process.env,
): Omit<CapturedWakePorts, "deliver" | "running"> & { readonly launches: string } {
  return {
    launches: hostedLaunchRecordsPath(environment),
    repositories: async () =>
      (await listRegisteredRepositories(defaultRepositoryRegistryPath(environment))).map(
        (registration) => registration.repositoryRoot,
      ),
    repositoryOf: async (sessionId) => (await loadRoomContext(sessionId))?.repositoryRoot ?? null,
    check: capturedWakeCheck,
    record: async (root, payload) =>
      appendCommitmentEvents(root, [{ type: "agent.commitment.woken", payload }]),
    noteMiss: noteCapturedWakeMiss,
    noteDeliveryFailed: (root, itemIds, now) =>
      noteCommitmentDeliveryFailures(root, "captured_wake", itemIds, now),
    watchQueue: (root, changed, failed) => {
      const watch = watchFiles([], changed, failed, [resolve(root, AGENT_MEMORY_QUEUE)]);
      if (watch.unwatched.length === 0) return () => watch.stop();
      watch.stop();
      return null;
    },
    queued,
    // The resident's standard error is its log; its standard output carries the core link.
    report: (root, message) => {
      process.stderr.write(`lervo commitment wake (${root}): ${message}\n`);
    },
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
    newId: () => randomUUID(),
    now: () => new Date(),
  };
}
