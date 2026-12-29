import type { DocumentFreshnessKind } from "./document-freshness-kind.js";
import {
  documentFreshnessLinks,
  documentFreshnessSummarySet,
  type DocumentFreshnessSummary,
} from "./document-freshness-summary-set.js";
import { pathNode } from "./relation-web-model.js";
import {
  relationSuspectsFor,
  type RelationChange,
  type RelationSuspectReason,
  type RelationSuspectSet,
} from "./relation-web-suspects.js";
import type { RelationWeb } from "./relation-web.js";

/**
 * ADR-0716 section 2: why a living document became suspect through the relation web. The relation
 * reasons of ADR-0562 apply on strong and header edges only, and the summary rule adds two:
 *
 * - `linked_document_suspect`: a summary document links a document that became suspect for a
 *   structural reason (superseded in full or in part, amended, removed, moved, or a package or
 *   command removed).
 * - `linked_summary_changed`: the change edits another summary document this summary links.
 */
export type DocumentFreshnessSuspicionReason =
  RelationSuspectReason | "linked_document_suspect" | "linked_summary_changed";

export interface DocumentFreshnessSuspicionEvidence {
  reason: DocumentFreshnessSuspicionReason;
  /** The named node, such as `path:packages/cli/` or the linked document. */
  target: string;
  /** One-based line in the suspect document, or zero when the evidence is in another document. */
  line: number;
  /**
   * A repository path behind the reason: the changed path, the declaring document, or the linked
   * document's own reason target. A package or command target stays a node identity.
   */
  via: string | null;
  part?: string;
  /**
   * Additive (ADR-1064): when the agent confirmed the document for exactly what this reason names.
   * An answered reason asks nothing any more; the entry's other reasons stay open.
   */
  answeredAt?: string;
}

export interface DocumentFreshnessSuspicion {
  documentPath: string;
  summary: boolean;
  reasons: DocumentFreshnessSuspicionEvidence[];
}

export interface DocumentFreshnessSuspicionResult {
  suspicions: DocumentFreshnessSuspicion[];
  /** The summary set derived from the same web. */
  summarySet: DocumentFreshnessSummary[];
  /** Documents a new header supersedes in full; they become historical. */
  superseded: RelationSuspectSet["superseded"];
}

/** An edge that names a target for one suspect document, at the line that names it. */
export interface DocumentFreshnessEdgeReference {
  documentPath: string;
  target: string;
  line: number;
}

const structuralReasons = new Set<DocumentFreshnessSuspicionReason>([
  "target_superseded",
  "superseded_in_part",
  "amended",
  "path_removed",
  "moved_target",
  "package_removed",
  "command_removed",
]);

/** The only reasons a pointer edge still raises. */
const removalReasons = new Set<DocumentFreshnessSuspicionReason>([
  "path_removed",
  "moved_target",
  "package_removed",
  "command_removed",
]);

/**
 * `target_amended` is informational: only the amendment's author knows which parts changed, so it
 * appears in a notice but blocks no `Stop` and reaches no provider.
 */
const informationalReasons = new Set<DocumentFreshnessSuspicionReason>(["target_amended"]);

/** Whether a reason of this kind asks for anything; `target_amended` only informs. */
export const documentFreshnessReasonAsks = (reason: string): boolean =>
  !informationalReasons.has(reason as DocumentFreshnessSuspicionReason);

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** True when a suspicion has an unanswered reason that blocks a `Stop` or reaches a provider. */
export function documentFreshnessSuspicionActionable(
  suspicion: DocumentFreshnessSuspicion,
): boolean {
  return suspicion.reasons.some(
    (reason) => reason.answeredAt === undefined && documentFreshnessReasonAsks(reason.reason),
  );
}

function structuralReason(
  suspicion: DocumentFreshnessSuspicion | undefined,
): DocumentFreshnessSuspicionEvidence | undefined {
  return suspicion?.reasons.find((reason) => structuralReasons.has(reason.reason));
}

/** Relation suspects of living documents, on strong and header edges, minus pointer edges. */
function directSuspicions(
  base: RelationSuspectSet,
  living: (path: string) => boolean,
  pointer: (edge: DocumentFreshnessEdgeReference) => boolean,
): Map<string, DocumentFreshnessSuspicion> {
  const direct = new Map<string, DocumentFreshnessSuspicion>();
  for (const suspect of base.suspects) {
    if (!living(suspect.document)) continue;
    const reasons: DocumentFreshnessSuspicionEvidence[] = [];
    for (const evidence of suspect.reasons) {
      if (evidence.strength !== "strong" && evidence.strength !== "header") continue;
      if (
        !removalReasons.has(evidence.reason) &&
        pointer({ documentPath: suspect.document, target: evidence.target, line: evidence.line })
      )
        continue;
      reasons.push({
        reason: evidence.reason,
        target: evidence.target,
        line: evidence.line,
        via: evidence.via ?? null,
        ...(evidence.part === undefined ? {} : { part: evidence.part }),
      });
    }
    if (reasons.length > 0)
      direct.set(suspect.document, { documentPath: suspect.document, summary: false, reasons });
  }
  return direct;
}

/** The summary rule: what a summary document's links make it suspect for. */
function summaryEvidence(input: {
  web: RelationWeb;
  summary: string;
  summaries: ReadonlySet<string>;
  changed: ReadonlySet<string>;
  direct: ReadonlyMap<string, DocumentFreshnessSuspicion>;
  living: (path: string) => boolean;
}): DocumentFreshnessSuspicionEvidence[] {
  const evidence: DocumentFreshnessSuspicionEvidence[] = [];
  const links = documentFreshnessLinks(input.web, input.summary, input.living);
  for (const [linked, line] of links) {
    const structural = structuralReason(input.direct.get(linked));
    if (structural !== undefined)
      evidence.push({
        reason: "linked_document_suspect",
        target: pathNode(linked),
        line,
        via: structural.target.startsWith("path:")
          ? structural.target.slice("path:".length)
          : structural.target,
      });
    if (input.summaries.has(linked) && input.changed.has(linked))
      evidence.push({
        reason: "linked_summary_changed",
        target: pathNode(linked),
        line,
        via: null,
      });
  }
  return evidence;
}

/**
 * ADR-0716 section 2: the living documents one change makes suspect. No provider decides it; a
 * document is suspect only through a relation web edge to what the change touched. Records,
 * historical and tool-generated documents, and weak-only reasons never appear.
 */
export function documentFreshnessSuspicionsFor(input: {
  web: RelationWeb;
  change: RelationChange;
  kindOf: (path: string) => DocumentFreshnessKind;
  summaryMinimumAreas: number;
  /** True for a pointer edge (three confirmations in a row for the same target and line). */
  pointer?: (edge: DocumentFreshnessEdgeReference) => boolean;
}): DocumentFreshnessSuspicionResult {
  const living = (path: string) => input.kindOf(path) === "living";
  const base = relationSuspectsFor(input.web, input.change);
  const direct = directSuspicions(base, living, input.pointer ?? (() => false));
  const summarySet = documentFreshnessSummarySet({
    web: input.web,
    living,
    minimumAreas: input.summaryMinimumAreas,
  });
  const summaries = new Set(summarySet.map((item) => item.documentPath));
  const changed = new Set([...input.change.changedPaths]);
  const deleted = new Set(input.change.deletedPaths);
  const result = new Map(direct);
  for (const summary of summaries) {
    if (deleted.has(summary)) continue;
    const evidence = summaryEvidence({
      web: input.web,
      summary,
      summaries,
      changed,
      direct,
      living,
    });
    const existing = result.get(summary);
    if (evidence.length === 0 && existing === undefined) continue;
    result.set(summary, {
      documentPath: summary,
      summary: true,
      reasons: [...(existing?.reasons ?? []), ...evidence],
    });
  }
  for (const [path, suspicion] of result)
    if (summaries.has(path) && !suspicion.summary)
      result.set(path, { ...suspicion, summary: true });
  return {
    suspicions: [...result.values()]
      .sort((left, right) => compare(left.documentPath, right.documentPath))
      .map((suspicion) => ({
        ...suspicion,
        reasons: [...suspicion.reasons].sort(
          (left, right) =>
            compare(left.reason, right.reason) ||
            compare(left.target, right.target) ||
            left.line - right.line,
        ),
      })),
    summarySet,
    superseded: base.superseded,
  };
}
