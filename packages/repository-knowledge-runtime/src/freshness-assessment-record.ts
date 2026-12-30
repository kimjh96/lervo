import {
  canonicalJson,
  DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
  storeDocumentFreshnessAssessment,
  type DocumentFreshnessAssessmentV1,
} from "@lervo/repository-knowledge";

import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { appendFreshnessMaintenanceEvent } from "./freshness-maintenance-events.js";

/**
 * Keeps an answer (ADR-0494): its receipt, the event that proves the receipt, then the answer the
 * readers find by its document. Returns the receipt's hash, or null when this store may not record
 * the event yet. The same answer kept twice has one receipt and one event.
 */
export async function recordFreshnessAssessment(input: {
  storage: FreshnessGenerationContext["storage"];
  findingDigest: string;
  assessment: DocumentFreshnessAssessmentV1;
}): Promise<string | null> {
  const { storage, assessment } = input;
  const receipt = await storage.artifacts.put(canonicalJson(assessment));
  const recorded = appendFreshnessMaintenanceEvent({
    storage,
    type: "document.freshness.assessment.recorded",
    receiptHash: receipt.contentHash,
    occurredAt: assessment.assessedAt,
    payload: {
      findingDigest: input.findingDigest,
      documentHash: assessment.documentHash,
      evidenceContractHash: DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
      outcome: assessment.outcome,
      dependencyDigest: assessment.dependencyDigest,
      verificationContractHash: assessment.verificationContractHash,
    },
  });
  if (!recorded) return null;
  await storeDocumentFreshnessAssessment(storage.paths.repositoryRoot, {
    receiptHash: receipt.contentHash,
    assessment,
  });
  return receipt.contentHash;
}
