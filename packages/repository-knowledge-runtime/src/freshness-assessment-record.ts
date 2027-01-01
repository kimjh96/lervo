import {
  canonicalJson,
  DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
  SettledAnswersUnreadError,
  storeDocumentFreshnessAssessment,
  type DocumentFreshnessAssessmentV1,
} from "@lervo/repository-knowledge";

import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { appendFreshnessMaintenanceEvent } from "./freshness-maintenance-events.js";

/**
 * Keeps an answer (ADR-0494): its receipt, the event that proves the receipt, then the answer the
 * readers find by its document. Returns the receipt's hash, or null when this store may not record
 * the event yet or the answers kept beside it could not be read, which an observation then reports
 * (ADR-1117). The same answer kept twice has one receipt and one event.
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
  const { contentHash: receiptHash } = receipt;
  try {
    await storeDocumentFreshnessAssessment(storage.paths.repositoryRoot, {
      receiptHash,
      assessment,
    });
  } catch (error) {
    if (error instanceof SettledAnswersUnreadError) return null;
    throw error;
  }
  return receiptHash;
}
