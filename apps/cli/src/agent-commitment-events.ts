// The commitment records (ADR-0696, "Events"): the `Stop` gate's refusals, a turn that ended after
// three, a gate that could not check, event resume's record of a wait that ended, and the wake of
// a captured commitment's holder. They hold
// identifiers and times only, never commitment text or a session's UUID, and need event schema
// 21; below it the gate is off and nothing is recorded.
import { resolve } from "node:path";

import { agentCommitmentEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import type {
  AgentCommitmentGatedEventPayload,
  AgentCommitmentGateUncheckedEventPayload,
  AgentCommitmentResumedEventPayload,
  AgentCommitmentUnfinishedEventPayload,
  AgentCommitmentWakeDeliveredEventPayload,
  AgentCommitmentWokenEventPayload,
} from "@lervo/schemas";

import { sha256 } from "./hosted-session-events.js";
import { withPrivateFileLock } from "./private-file-lock.js";

export type CommitmentGateEvent =
  | { readonly type: "agent.commitment.gated"; readonly payload: AgentCommitmentGatedEventPayload }
  | {
      readonly type: "agent.commitment.unfinished";
      readonly payload: AgentCommitmentUnfinishedEventPayload;
    }
  | {
      readonly type: "agent.commitment.gate_unchecked";
      readonly payload: AgentCommitmentGateUncheckedEventPayload;
    }
  /** Event resume's record (ADR-0696 part 2): a wait ended and its holder was given the event. */
  | {
      readonly type: "agent.commitment.resumed";
      readonly payload: AgentCommitmentResumedEventPayload;
    }
  /** A captured commitment's holder was woken, once per item version (ADR-0696). */
  | { readonly type: "agent.commitment.woken"; readonly payload: AgentCommitmentWokenEventPayload }
  /** The holder's session took that wake, under the wake record's `deliveryId`. */
  | {
      readonly type: "agent.commitment.wake_delivered";
      readonly payload: AgentCommitmentWakeDeliveredEventPayload;
    };

const POLICY_VERSION = sha256("lervo.agent-commitment-gate.v1");

/** Appends `event`, or nothing when the writer selects a schema below 21. */
export function appendCommitmentGateEvent(
  storage: Pick<ProjectStorage, "manifest" | "events" | "writableEventSchemaVersion">,
  event: CommitmentGateEvent,
): "recorded" | "inactive" {
  if ((storage.writableEventSchemaVersion ?? 1) < agentCommitmentEventSchemaVersion)
    return "inactive";
  const digest = sha256(JSON.stringify([event.type, event.payload])).slice(7, 39);
  const eventId = `evt_${digest}`;
  if (storage.events.get(eventId)) return "recorded";
  // A resumed or woken record names no session: its run is the commitment's item.
  const anchor =
    event.type === "agent.commitment.resumed" ||
    event.type === "agent.commitment.woken" ||
    event.type === "agent.commitment.wake_delivered"
      ? `${event.payload.agentId}\0${event.payload.itemId}`
      : `${event.payload.agentId ?? "system"}\0${event.payload.providerSessionDigest}`;
  storage.events.append({
    eventId,
    projectId: storage.manifest.projectId,
    runId: `run_commitment_${sha256(anchor).slice(7, 31)}`,
    sessionId: `ses_commitment_${digest.slice(0, 24)}`,
    type: event.type,
    schemaVersion: agentCommitmentEventSchemaVersion,
    occurredAt: event.payload.occurredAt,
    actor: { kind: "system" },
    policyVersion: POLICY_VERSION,
    payload: { ...event.payload },
  });
  return "recorded";
}

/** Appends `events` in one store session; a store that cannot take them answers `unavailable`. */
export async function appendCommitmentEvents(
  root: string,
  events: readonly CommitmentGateEvent[],
): Promise<"recorded" | "inactive" | "unavailable"> {
  try {
    const storage = await openProjectStorage(root);
    try {
      let outcome: "recorded" | "inactive" = "recorded";
      for (const event of events) outcome = appendCommitmentGateEvent(storage, event);
      return outcome;
    } finally {
      await storage.close();
    }
  } catch {
    return "unavailable";
  }
}

/**
 * Records `event` in the repository at `root`. An event the store could not take waits in a
 * private marker, `pending-events.json`, and the next gate in the repository records it first:
 * each event's ID derives from its type and payload, so recording it again changes nothing.
 * Answers `pending` when it waits there, and `unavailable` when even the marker failed.
 */
export async function recordCommitmentGateEvent(
  root: string,
  event: CommitmentGateEvent,
  append: typeof appendCommitmentEvents = appendCommitmentEvents,
): Promise<"recorded" | "inactive" | "pending" | "unavailable"> {
  const outcome = await append(root, [event]);
  if (outcome !== "unavailable") return outcome;
  return withPrivateFileLock(pendingPath(root), async () => {
    const pending = [...(await readPending(root)), event].slice(-PENDING_LIMIT);
    await writePrivateJsonFile(pendingPath(root), { schemaVersion: 1, events: pending });
    return "pending" as const;
  }).catch(() => "unavailable" as const);
}

/** Records the events earlier gates could not, and drops them from the marker once recorded. */
export async function recordPendingCommitmentGateEvents(root: string): Promise<void> {
  const path = pendingPath(root);
  await withPrivateFileLock(path, async () => {
    const pending = await readPending(root);
    if (pending.length === 0 || (await appendCommitmentEvents(root, pending)) === "unavailable")
      return;
    await writePrivateJsonFile(path, { schemaVersion: 1, events: [] });
  });
}

const PENDING_ROOT = ".lervo/state/knowledge/agent-memory/gate";
/** The events the marker keeps; far more than store failures between two gates. */
const PENDING_LIMIT = 64;
const TYPES: readonly string[] = [
  "agent.commitment.gated",
  "agent.commitment.unfinished",
  "agent.commitment.gate_unchecked",
  "agent.commitment.resumed",
  "agent.commitment.wake_delivered",
];

const pendingPath = (root: string) => resolve(root, PENDING_ROOT, "pending-events.json");

/** The events that wait in the pending marker, for a reader that must count them as recorded. */
export const pendingCommitmentEvents = (root: string) => readPending(root);

async function readPending(root: string): Promise<CommitmentGateEvent[]> {
  const file = await readPrivateJsonFile(pendingPath(root), 256 * 1024);
  if (file.status !== "read") return [];
  const events = (file.value as { events?: unknown }).events;
  return (Array.isArray(events) ? events : []).filter(
    (event): event is CommitmentGateEvent =>
      typeof (event as { type?: unknown } | null)?.type === "string" &&
      TYPES.includes((event as { type: string }).type) &&
      typeof (event as { payload?: unknown }).payload === "object",
  );
}
