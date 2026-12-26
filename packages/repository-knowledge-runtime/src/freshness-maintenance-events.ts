import {
  writerEventSchemaVersion,
  knowledgeMaintenanceEventSchemaVersion,
} from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  documentFreshnessAssessmentEventId,
  documentFreshnessRecoveryEventId,
  sha256,
} from "@lervo/repository-knowledge";

/**
 * Version 5 producers stay off until the existing reader-evidence activation proves support.
 *
 * The event ID comes from the identity the assessment store reads back with. ADR-0706: a recovery
 * names its time too, since its receipt carries none and the same recovery can recur later.
 */
export function appendFreshnessMaintenanceEvent(input: {
  storage: Pick<ProjectStorage, "events" | "manifest" | "writableEventSchemaVersion">;
  type: "document.freshness.evidence.recovered" | "document.freshness.assessment.recorded";
  receiptHash: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}): boolean {
  if (
    writerEventSchemaVersion(input.storage.writableEventSchemaVersion) <
    knowledgeMaintenanceEventSchemaVersion
  )
    return false;
  const eventId =
    input.type === "document.freshness.evidence.recovered"
      ? documentFreshnessRecoveryEventId(input.receiptHash, input.occurredAt)
      : documentFreshnessAssessmentEventId(input.receiptHash);
  const scope = sha256(input.receiptHash).slice(7, 31);
  input.storage.events.append({
    eventId,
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
