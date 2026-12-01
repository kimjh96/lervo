// The `Stop` gate's records (ADR-0695, "Events"): each refusal, a turn that ended after three, and
// a gate that could not check, by identifiers and times only, never commitment text or a session's
// UUID. They need event schema 21; below it the gate is off and records nothing.
import { agentCommitmentEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import type {
  AgentCommitmentGatedEventPayload,
  AgentCommitmentGateUncheckedEventPayload,
  AgentCommitmentUnfinishedEventPayload,
} from "@lervo/schemas";

import { sha256 } from "./hosted-session-events.js";

export type CommitmentGateEvent =
  | { readonly type: "agent.commitment.gated"; readonly payload: AgentCommitmentGatedEventPayload }
  | {
      readonly type: "agent.commitment.unfinished";
      readonly payload: AgentCommitmentUnfinishedEventPayload;
    }
  | {
      readonly type: "agent.commitment.gate_unchecked";
      readonly payload: AgentCommitmentGateUncheckedEventPayload;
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
  const anchor = `${event.payload.agentId}\0${event.payload.providerSessionDigest}`;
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

/** Records `event` in the repository at `root`; a store that cannot take it answers `unavailable`. */
export async function recordCommitmentGateEvent(
  root: string,
  event: CommitmentGateEvent,
): Promise<"recorded" | "inactive" | "unavailable"> {
  try {
    const storage = await openProjectStorage(root);
    try {
      return appendCommitmentGateEvent(storage, event);
    } finally {
      await storage.close();
    }
  } catch {
    return "unavailable";
  }
}
