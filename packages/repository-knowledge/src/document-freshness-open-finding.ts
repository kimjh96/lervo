/** Which question a document raises for the background, if any: one finding with every reason. */

import {
  askableFinding,
  type GivenUpFreshnessQuestion,
} from "./document-freshness-askable-question.js";
import { answeredQuestions } from "./document-freshness-assessment-store.js";
import { documentFreshnessFindingAnswered } from "./document-freshness-assessment.js";
import type {
  DocumentFreshnessFindingSource,
  DocumentFreshnessFindingV1,
  DocumentFreshnessPublicationGroup,
  DocumentFreshnessReference,
  DocumentFreshnessRemovedName,
} from "./document-freshness-contract.js";
import { documentFreshnessFinding } from "./document-freshness-finding.js";
import {
  joinedSuspicion,
  openSuspicions,
  type RaisedRevisions,
} from "./document-freshness-joined-suspicion.js";
import { connectedPathChanges, suspicionNamedObjects } from "./document-freshness-path-changes.js";
import { suspicionInput } from "./document-freshness-queued-findings.js";
import type { ReferenceTargetHistory } from "./document-freshness-reference-history.js";
import {
  freshnessReferenceHistoryTargets,
  freshnessReferenceMayBeNeverTracked,
  freshnessReferenceMissing,
  markNeverTrackedReferences,
} from "./document-freshness-references.js";

/** What an observation keeps of a document it read. */
export interface ObservedDocument {
  path: string;
  documentHash: string;
  blobNames: string[];
  publicationGroup: DocumentFreshnessPublicationGroup;
  references: DocumentFreshnessReference[];
  removedNames: DocumentFreshnessRemovedName[];
}

/** ADR-1152: whether the document names an absent path that history has not decided yet. */
function waitsForHistory(document: ObservedDocument, history: ReferenceTargetHistory): boolean {
  return document.references
    .filter(freshnessReferenceMayBeNeverTracked)
    .flatMap(freshnessReferenceHistoryTargets)
    .some((target) => history.undecided.has(target));
}

/**
 * The question a document raises, or null when nothing asks about it any more: its suspicions
 * are settled, no source is left, or a kept answer names this same finding (ADR-1117). A document
 * that waits for history is not asked, because a path that never was would be called removed.
 */
export async function openFinding(input: {
  root: string;
  head: string;
  document: ObservedDocument;
  sources: ReadonlySet<DocumentFreshnessFindingSource>;
  suspicions: Parameters<typeof openSuspicions>[0]["suspicions"];
  revisions: RaisedRevisions;
  assessments: Parameters<typeof answeredQuestions>[0];
  history: ReferenceTargetHistory;
  supersededBy: string | null;
  detectedAt: string;
  givenUp: GivenUpFreshnessQuestion;
}): Promise<DocumentFreshnessFindingV1 | "waits_for_history" | null> {
  const { root, head, document, suspicions, revisions } = input;
  const { path, documentHash } = document;
  const answered = answeredQuestions(input.assessments, path, documentHash);
  const open = openSuspicions({ suspicions, revisions, document, answered });
  const sources = [...input.sources].filter(
    (source) =>
      (source !== "document_suspect" || open.length > 0) &&
      (source !== "code_name_missing" || document.removedNames.length > 0),
  );
  if (sources.length === 0) return null;
  if (waitsForHistory(document, input.history)) return "waits_for_history";
  const references = markNeverTrackedReferences(document.references, input.history.neverTracked);
  const missingTargets = [
    ...new Set(references.filter(freshnessReferenceMissing).map((item) => item.target)),
  ].sort();
  const finding = await askableFinding({
    open,
    givenUp: input.givenUp,
    findingOf: async (asked) => {
      const queued = await joinedSuspicion({ root, head, revisions, open: asked });
      return documentFreshnessFinding({
        documentPath: path,
        documentHash,
        currentRevision: head,
        suspicion: suspicionInput(queued),
        sources,
        connectedPathChanges: await connectedPathChanges({ root, head, queued, missingTargets }),
        namedObjects: await suspicionNamedObjects({ root, head, queued }),
        references,
        removedNames: document.removedNames,
        publicationGroup: document.publicationGroup,
        supersededBy: input.supersededBy,
        detectedAt: input.detectedAt,
      });
    },
  });
  const asks = finding.reasons.length > 0 && finding.publicationGroup !== "historical";
  return asks && !documentFreshnessFindingAnswered(finding, answered) ? finding : null;
}
