import type {
  DocumentFreshnessFindingSource,
  DocumentFreshnessFindingSuspicion,
  DocumentFreshnessFindingV1,
  DocumentFreshnessNamedObject,
  DocumentFreshnessPathChange,
  DocumentFreshnessPublicationGroup,
  DocumentFreshnessReason,
  DocumentFreshnessReference,
  DocumentFreshnessRemovedName,
} from "./document-freshness-contract.js";
import { freshnessReferenceMissing } from "./document-freshness-references.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { nodePath } from "./relation-web-model.js";

const reasonOrder: DocumentFreshnessReason[] = [
  "connected_path_changed",
  "connected_path_deleted",
  "connected_command_removed",
  "code_name_removed",
  "related_document_changed",
  "reference_target_missing",
  "review_interval_elapsed",
  "managed_input_changed",
  "superseded_by",
];

/** ADR-0716: the provider-facing reason of each actionable suspicion reason. */
const suspicionReasons: ReadonlyMap<string, DocumentFreshnessReason> = new Map([
  ["path_removed", "connected_path_deleted"],
  ["moved_target", "connected_path_deleted"],
  ["package_removed", "connected_path_deleted"],
  ["command_removed", "connected_command_removed"],
  ["target_superseded", "related_document_changed"],
  ["superseded_in_part", "related_document_changed"],
  ["amended", "related_document_changed"],
  ["linked_document_suspect", "related_document_changed"],
  ["linked_summary_changed", "related_document_changed"],
]);

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** A queued suspicion as the finding sees it: its reasons and the revision before the change. */
export interface DocumentFreshnessFindingSuspicionInput {
  baseRevision: string | null;
  raisedAt: string;
  reasons: readonly DocumentFreshnessFindingSuspicion[];
}

/**
 * Maps one queued ADR-0716 suspicion and the detection-side enrichment to the freshness input.
 * Pure: every field comes from the suspicion, the drift lint sources, or the Git enrichment; the
 * freshness stage infers nothing itself. `target_amended` is informational and maps to nothing.
 */
export function documentFreshnessFinding(input: {
  documentPath: string;
  documentHash: string;
  currentRevision: string;
  suspicion: DocumentFreshnessFindingSuspicionInput | null;
  sources: readonly DocumentFreshnessFindingSource[];
  connectedPathChanges: readonly DocumentFreshnessPathChange[];
  references: readonly DocumentFreshnessReference[];
  removedNames?: readonly DocumentFreshnessRemovedName[];
  namedObjects?: readonly DocumentFreshnessNamedObject[];
  publicationGroup: DocumentFreshnessPublicationGroup;
  supersededBy: string | null;
  detectedAt: string;
}): DocumentFreshnessFindingV1 {
  const reasons = new Set<DocumentFreshnessReason>();
  const changes = [...input.connectedPathChanges].sort((left, right) =>
    compare(left.path, right.path),
  );
  const suspicions = [...(input.suspicion?.reasons ?? [])].sort(
    (left, right) =>
      compare(left.reason, right.reason) ||
      compare(left.target, right.target) ||
      left.line - right.line,
  );
  for (const suspicion of suspicions) {
    if (suspicion.reason === "path_changed") {
      const changedPath = suspicion.via ?? nodePath(suspicion.target) ?? suspicion.target;
      const change = changes.find((item) => item.path === changedPath);
      reasons.add(
        change?.disposition === "deleted" || change?.disposition === "renamed"
          ? "connected_path_deleted"
          : "connected_path_changed",
      );
      continue;
    }
    const reason = suspicionReasons.get(suspicion.reason);
    if (reason !== undefined) reasons.add(reason);
  }
  const references = [...input.references].sort(
    (left, right) =>
      left.line - right.line ||
      compare(left.target, right.target) ||
      compare(left.symbol ?? "", right.symbol ?? ""),
  );
  if (references.some(freshnessReferenceMissing)) reasons.add("reference_target_missing");
  const removedNames = [...(input.removedNames ?? [])].sort(
    (left, right) => left.line - right.line || compare(left.name, right.name),
  );
  if (removedNames.length > 0) reasons.add("code_name_removed");
  if (input.supersededBy !== null) reasons.add("superseded_by");
  const namedObjects = [...(input.namedObjects ?? [])].sort((left, right) =>
    compare(left.path, right.path),
  );
  const body = {
    schemaVersion: 1 as const,
    sources: [...new Set(input.sources)].sort(compare),
    documentPath: input.documentPath,
    documentHash: input.documentHash,
    verifiedRevision: input.suspicion?.baseRevision ?? null,
    reasons: reasonOrder.filter((reason) => reasons.has(reason)),
    connectedPathChanges: changes,
    references,
    publicationGroup: input.publicationGroup,
    supersededBy: input.supersededBy,
    ...(suspicions.length === 0 ? {} : { suspicions }),
    ...(removedNames.length === 0 ? {} : { removedNames }),
    ...(namedObjects.length === 0 ? {} : { namedObjects }),
  };
  // The revision a finding was observed at is not its identity: path changes and
  // named objects carry their object hashes, so an unrelated commit leaves the finding, its attempts, debt, and holds unchanged.
  return {
    ...body,
    ...(input.suspicion === null ? {} : { suspicionRaisedAt: input.suspicion.raisedAt }),
    currentRevision: input.currentRevision,
    findingDigest: sha256(canonicalJson(body)),
    detectedAt: input.detectedAt,
  };
}

/** ADR-0461 fence input: changes whenever any finding's evidence or bytes change. */
export function documentFreshnessFindingsDigest(
  findings: readonly Pick<DocumentFreshnessFindingV1, "findingDigest">[],
): string {
  return sha256(canonicalJson(findings.map((finding) => finding.findingDigest).sort(compare)));
}

/** A finding with no actionable reason cannot be edited from evidence. */
export function documentFreshnessFindingActionable(finding: DocumentFreshnessFindingV1): boolean {
  return finding.reasons.some((reason) => reason !== "review_interval_elapsed");
}
