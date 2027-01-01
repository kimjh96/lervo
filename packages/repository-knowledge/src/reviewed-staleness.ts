// What a review's answer says of a document that was judged stale without it (ADR-0562). The
// judgment itself knows of no review, so it stays true when an answer comes, ends, or goes
// (ADR-1197).
import {
  documentFreshnessAssessmentCovers,
  documentFreshnessAssessmentEndsAt,
  documentFreshnessDependencyLookups,
  documentFreshnessDependencyObjectsMatch,
  documentFreshnessDependencyPaths,
  type DocumentFreshnessAssessmentV1,
} from "./document-freshness-assessment.js";
import type { StalenessJudgment } from "./document-staleness-judgment.js";
import type { KeptStalenessJudgments } from "./kept-staleness-judgments.js";

/** The reasons a review can answer: it read the document as it stands beside what changed. */
const ANSWERABLE: ReadonlySet<string> = new Set([
  "connected_path_changed",
  "review_interval_elapsed",
]);

function answerable(judgment: StalenessJudgment): boolean {
  return (
    "finding" in judgment && judgment.finding.reasons.every((reason) => ANSWERABLE.has(reason))
  );
}

/** A document, and what it came to without its review; null while that is still to be judged. */
interface ReviewedDocument {
  path: string;
  textHash: string;
  judgment: StalenessJudgment | null;
}

/** The answers that reviews gave of documents, asked at one HEAD. */
export class StalenessReviews {
  private readonly byDocument: ReadonlyMap<string, DocumentFreshnessAssessmentV1>;

  constructor(
    assessments: readonly DocumentFreshnessAssessmentV1[],
    private readonly at: {
      /** The policy a review has to have answered under; without one, none answers. */
      policyHash: string | undefined;
      head: string;
      now: Date;
      /** Remembers whether an answer's files are still those it read. */
      kept: KeptStalenessJudgments | undefined;
    },
  ) {
    // The first one of a document is the one that counts.
    this.byDocument = new Map(
      at.policyHash === undefined
        ? []
        : [...assessments].reverse().map((item) => [item.documentPath, item]),
    );
  }

  /** What Git has to say of `documents` before `judged` can be asked about them. */
  lookups(documents: readonly ReviewedDocument[]): string[] {
    return documents.flatMap(({ path, judgment }) => {
      const assessment = this.byDocument.get(path);
      if (assessment === undefined || (judgment !== null && !answerable(judgment))) return [];
      return this.known(assessment) === null
        ? documentFreshnessDependencyLookups(assessment.dependency, this.at.head)
        : [];
    });
  }

  /** What the document comes to once its review, if it has one, has answered what it can. */
  judged(
    { path, textHash, judgment }: ReviewedDocument & { judgment: StalenessJudgment },
    objects: ReadonlyMap<string, string | null>,
  ): StalenessJudgment {
    const assessment = this.byDocument.get(path);
    const { policyHash, now } = this.at;
    if (
      assessment === undefined ||
      policyHash === undefined ||
      !("finding" in judgment) ||
      !answerable(judgment) ||
      !documentFreshnessAssessmentCovers({
        ...{ assessment, documentHash: textHash, policyHash, now },
        connectedPaths: judgment.finding.connectedPaths,
      }) ||
      !this.stands(assessment, objects)
    )
      return judgment;
    return {
      status: "current",
      reviewDueAt: documentFreshnessAssessmentEndsAt(assessment).toISOString(),
    };
  }

  private known({ dependency, dependencyDigest }: DocumentFreshnessAssessmentV1): boolean | null {
    return (
      this.at.kept?.standing(dependencyDigest, documentFreshnessDependencyPaths(dependency)) ?? null
    );
  }

  /** Whether HEAD holds what the review read. Its digest names all of that, and was checked. */
  private stands(
    assessment: DocumentFreshnessAssessmentV1,
    objects: ReadonlyMap<string, string | null>,
  ): boolean {
    const known = this.known(assessment);
    if (known !== null) return known;
    const { dependency, dependencyDigest } = assessment;
    const stands = documentFreshnessDependencyObjectsMatch(dependency, objects, this.at.head);
    this.at.kept?.learnStanding(dependencyDigest, stands);
    return stands;
  }
}
