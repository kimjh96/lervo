import type {
  AdapterContextDocumentRole,
  ContextEvidence,
  ContextScope,
  DocumentRegistry,
  HandoffBundle,
  KnowledgeContextMetadata,
  RoleProfile,
  SelectionReasonCode,
  SharedContextPublication,
} from "@lervo/schemas";
import type { SearchRecommendationBatch } from "@lervo/search";

export interface ContextRunCoordinates {
  projectId: string;
  runId: string;
  sessionId: string;
  roleId: string;
}

export interface ContextDocumentCandidate {
  documentId: string;
  path: string;
  connectedPaths: readonly string[];
  source: "instruction" | "registry" | "knowledge" | "workstream" | "agent_context";
  documentRole: AdapterContextDocumentRole;
  referenceEligible: boolean;
  knowledgeContext?: KnowledgeContextMetadata;
  expectedContentHash?: string;
}

export interface ContextSelectionReason {
  reasonCode: SelectionReasonCode;
  ruleId: string;
}

export interface PlannedContextDocument {
  documentId: string;
  path: string;
  required: true;
  scope: ContextScope;
  documentRole: AdapterContextDocumentRole;
  referenceEligible: boolean;
  reasons: ContextSelectionReason[];
  sharedContextIds: string[];
  expectedContentHash?: string;
  knowledgeContext?: KnowledgeContextMetadata;
}

export interface ContextPlan {
  coordinates: ContextRunCoordinates;
  documents: PlannedContextDocument[];
  evidence: ContextEvidence[];
  createdAt: string;
}

export interface ContextHandoffInput {
  bundle: HandoffBundle;
  producerRole: RoleProfile;
}

export type DocumentRuleMap = Readonly<Record<string, readonly string[]>>;

export interface CreateContextPlanInput {
  coordinates: ContextRunCoordinates;
  registry: DocumentRegistry;
  role: RoleProfile;
  expectedPaths: readonly string[];
  documentRules: DocumentRuleMap;
  instructionDocuments: readonly ContextDocumentCandidate[];
  publications: readonly SharedContextPublication[];
  handoffs: readonly ContextHandoffInput[];
  recommendationBatches?: readonly SearchRecommendationBatch[];
  additionalCandidates?: readonly ContextDocumentCandidate[];
  policyVersion: string;
  recordedAt: Date;
  createReceiptId?: () => string;
}

export interface LoadedContextDocument extends PlannedContextDocument {
  bytes: Uint8Array;
  contentHash: string;
  byteCount: number;
  sourceRevision: string;
}

export interface LoadedContext {
  plan: ContextPlan;
  documents: LoadedContextDocument[];
  evidence: ContextEvidence[];
  loadedAt: string;
}

export interface PrepareContextInput extends Omit<CreateContextPlanInput, "instructionDocuments"> {
  repositoryRoot: string;
  instructionTargets?: import("./instruction-conditions.js").InstructionTargets;
  sourceRevision: string;
}

export type ContextInvalidationReason =
  | "content_changed"
  | "document_missing"
  | "publication_document_changed"
  | "document_unsafe"
  | "publication_access_revoked"
  | "publication_content_changed"
  | "publication_expired"
  | "publication_missing"
  | "publication_not_yet_published"
  | "publication_superseded";

export interface ContextInvalidation {
  documentId: string;
  reason: ContextInvalidationReason;
  sharedContextId?: string;
  previousContentHash?: string;
  currentContentHash?: string;
}

export type ContextSnapshotValidation =
  { valid: true; invalidations: [] } | { valid: false; invalidations: ContextInvalidation[] };

export type ContextPreparationErrorCode =
  | "content_expectation_conflict"
  | "content_hash_mismatch"
  | "document_changed_during_read"
  | "duplicate_document_path"
  | "duplicate_handoff_id"
  | "duplicate_shared_context_id"
  | "document_missing"
  | "document_not_registered"
  | "document_read_failed"
  | "document_too_large"
  | "handoff_invalid"
  | "handoff_recipient_mismatch"
  | "invalid_expected_path"
  | "invalid_context_evidence"
  | "invalid_loaded_context"
  | "invalid_context_plan"
  | "invalid_path_rule"
  | "invalid_search_recommendation"
  | "receipt_id_conflict"
  | "instruction_catalog_overflow"
  | "required_rule_unresolved"
  | "shared_context_document_missing"
  | "unsafe_document_path";

/**
 * ADR-0820: whether each failure follows from the repository's bytes or the caller's input, so it
 * repeats on every attempt at the same snapshot. A read that failed or raced a write may not.
 */
const CONTENT_BOUND_FAILURES: Readonly<Record<ContextPreparationErrorCode, boolean>> = {
  content_expectation_conflict: true,
  content_hash_mismatch: true,
  document_changed_during_read: false,
  duplicate_document_path: true,
  duplicate_handoff_id: true,
  duplicate_shared_context_id: true,
  document_missing: true,
  document_not_registered: true,
  // A file system call failed; the same bytes may read on the next attempt.
  document_read_failed: false,
  document_too_large: true,
  handoff_invalid: true,
  handoff_recipient_mismatch: true,
  invalid_expected_path: true,
  invalid_context_evidence: true,
  invalid_loaded_context: true,
  invalid_context_plan: true,
  invalid_path_rule: true,
  invalid_search_recommendation: true,
  receipt_id_conflict: true,
  instruction_catalog_overflow: true,
  required_rule_unresolved: true,
  shared_context_document_missing: true,
  unsafe_document_path: true,
};

export class ContextPreparationError extends Error {
  /** ADR-0820: retrying at the same snapshot repeats this failure. */
  readonly contentBound: boolean;

  constructor(
    readonly code: ContextPreparationErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ContextPreparationError";
    this.contentBound = CONTENT_BOUND_FAILURES[code];
  }
}
