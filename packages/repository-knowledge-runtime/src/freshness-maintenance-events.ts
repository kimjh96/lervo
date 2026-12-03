import type { ProjectStorage } from "@lervo/project-storage";
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

/**
 * Version 5 producers stay off until the existing reader-evidence activation proves support.
 *
 * ADR-0705: the event's content carries its time, so its identity does too. A recovery whose
 * record left the cycle state can recur with the same receipt; it is a new event, never an
 * `event_id_conflict` that fails every later cycle before the state is written. Appending the
 * same receipt at the same time again stays idempotent.
 */
export function appendFreshnessMaintenanceEvent(input: {
  storage: Pick<ProjectStorage, "events" | "manifest" | "writableEventSchemaVersion">;
  type: "document.freshness.evidence.recovered" | "document.freshness.assessment.recorded";
  receiptHash: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}): boolean {
  if ((input.storage.writableEventSchemaVersion ?? 1) < 5) return false;
  const identity = sha256(canonicalJson([input.type, input.receiptHash, input.occurredAt])).slice(
    7,
    39,
  );
  const scope = sha256(input.receiptHash).slice(7, 31);
  input.storage.events.append({
    eventId: `evt_${identity}`,
    projectId: input.storage.manifest.projectId,
    runId: `run_maintenance_${scope}`,
    sessionId: `ses_maintenance_${scope}`,
    occurredAt: input.occurredAt,
    actor: { kind: "system" },
    schemaVersion: 5,
    policyVersion: sha256("lervo.knowledge-maintenance.v1"),
    type: input.type,
    payload: {
      projectId: input.storage.manifest.projectId,
      ...input.payload,
      receiptHash: input.receiptHash,
      occurredAt: input.occurredAt,
    },
  });
  return true;
}
