import { documentFreshnessUserOwnedChange } from "./document-freshness-candidate-state.js";
import { canonicalJson, sha256 } from "./integrity.js";
import type {
  DocumentFreshnessCandidateV1,
  DocumentFreshnessFindingSuspicion,
  DocumentFreshnessFindingV1,
} from "./document-freshness-contract.js";
import { documentFreshnessReasonAsks } from "./document-freshness-suspicion.js";
import { MAXIMUM_SUSPICION_REASONS } from "./document-freshness-suspicion-queue.js";

export const DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT = sha256(
  "lervo.document-freshness.evidence.v3.relation-suspicions",
);
export const DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT = sha256(
  canonicalJson([
    DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
    "lervo.document-freshness.assessment.v1.independent-no-change",
  ]),
);

/** ADR-1117: the suspicion a judgment was asked about: when it was raised, and why. */
export interface DocumentFreshnessQuestion {
  raisedAt: string;
  /** The finding that asked. Left out in a judgment an older version made. */
  findingDigest?: string;
  reasons: Array<Pick<DocumentFreshnessFindingSuspicion, "reason" | "target" | "via">>;
}

export interface DocumentFreshnessDependencyWitness {
  schemaVersion: 1;
  policyHash: string;
  verificationContractHash: string;
  referenceDigest: string;
  objects: Array<{ path: string; objectName: string | null }>;
  /**
   * ADR-0943: directories the document only refers to. The reference holds while the directory
   * exists, so its content is not a dependency. Left out when there is none.
   */
  directories?: string[];
  /**
   * ADR-1070: files the document only refers to. The judgment never read them, so it holds while
   * each is still a file; a later settlement still compares the exact object. Left out when none.
   */
  references?: Array<{ path: string; objectName: string }>;
  /**
   * ADR-1070: referenced paths that may not be read, by name only. Nothing binds them, so a report
   * about one is never settled by this judgment. Left out when there is none.
   */
  unread?: string[];
  /**
   * ADR-1134: changed folders whose changes the judgment read as a list, because one question cannot
   * carry them whole. Left out when there is none.
   */
  listed?: string[];
  /** ADR-1066: the removed code names the judgment was asked about, left out when there is none. */
  removedNames?: string[];
  /**
   * ADR-1117: the question the judgment answers, and the only one it closes. Left out when no
   * suspicion was asked about, and in a judgment an older version made, which closes none.
   */
  question?: DocumentFreshnessQuestion;
  evidence: Array<{ path: string; hash: string }>;
}

export interface DocumentFreshnessAssessmentV1 {
  schemaVersion: 1;
  documentPath: string;
  documentHash: string;
  /**
   * ADR-1066: every removed code name answered for these bytes, those of the assessment this one
   * replaces included. Left out when there is none.
   */
  answeredNames?: string[];
  /**
   * ADR-1125: the questions the assessments this one replaces answered for these bytes, newest
   * first. Left out when there is none.
   */
  answeredQuestions?: DocumentFreshnessQuestion[];
  assessedRevision: string;
  assessedAt: string;
  dependency: DocumentFreshnessDependencyWitness;
  dependencyDigest: string;
  evidenceBundleHash: string;
  reviewerIdentity: string;
  verificationContractHash: string;
  outcome: "verified_no_change";
}

/** The question a finding asks, or undefined when no suspicion raised it. */
export function documentFreshnessQuestion(
  finding: Pick<DocumentFreshnessFindingV1, "findingDigest" | "suspicions" | "suspicionRaisedAt">,
): DocumentFreshnessQuestion | undefined {
  if (finding.suspicionRaisedAt === undefined) return undefined;
  const reasons = new Map(
    (finding.suspicions ?? [])
      .filter(({ reason }) => documentFreshnessReasonAsks(reason))
      .map(({ reason, target, via }) => [
        reasonKey({ reason, target, via }),
        { reason, target, via },
      ]),
  );
  return {
    raisedAt: finding.suspicionRaisedAt,
    findingDigest: finding.findingDigest,
    reasons: [...reasons.values()],
  };
}

const reasonKey = ({ reason, target, via }: DocumentFreshnessQuestion["reasons"][number]) =>
  canonicalJson([reason, target, via]);

/**
 * ADR-1117: whether an answer to `asked` answers `raised` too: it was raised no later, for no other
 * reason. What came up while the answer waited for its review is a question of its own.
 */
export function documentFreshnessQuestionAnswers(
  asked: DocumentFreshnessQuestion | undefined,
  raised: DocumentFreshnessQuestion,
): boolean {
  if (asked === undefined || Date.parse(raised.raisedAt) > Date.parse(asked.raisedAt)) return false;
  const answered = new Set(asked.reasons.map(reasonKey));
  return raised.reasons.every(
    (reason) => !documentFreshnessReasonAsks(reason.reason) || answered.has(reasonKey(reason)),
  );
}

/**
 * ADR-1117: whether an answer was given to this very finding: the same document bytes, change, and
 * reasons, whenever they were recorded. Admission never asks an answered finding again, so one that
 * is recorded again has to be closed by its answer.
 */
export function documentFreshnessFindingAnswered(
  finding: Pick<DocumentFreshnessFindingV1, "findingDigest">,
  answered: readonly DocumentFreshnessQuestion[],
): boolean {
  return answered.some((question) => question.findingDigest === finding.findingDigest);
}

/** The most carried questions, and the most reasons over them, one assessment keeps. */
const MAXIMUM_CARRIED_QUESTIONS = 64;

/**
 * ADR-1125: the earlier questions an answer to `asked` carries on. One it answers too is kept by its
 * finding's digest alone, which still closes that very finding when it is recorded again. Past the
 * bound the oldest go, and what they answered may be asked once more.
 */
export function carriedFreshnessQuestions(
  asked: DocumentFreshnessQuestion | undefined,
  earlier: readonly DocumentFreshnessQuestion[],
): DocumentFreshnessQuestion[] {
  const kept: DocumentFreshnessQuestion[] = [];
  let reasons = 0;
  for (const question of [...earlier].sort(
    (left, right) => Date.parse(right.raisedAt) - Date.parse(left.raisedAt),
  )) {
    const { raisedAt, findingDigest } = question;
    if (findingDigest !== undefined && findingDigest === asked?.findingDigest) continue;
    const covered = documentFreshnessQuestionAnswers(asked, question);
    if (covered && findingDigest === undefined) continue;
    const item = covered ? { raisedAt, findingDigest: findingDigest!, reasons: [] } : question;
    reasons += item.reasons.length;
    if (kept.length === MAXIMUM_CARRIED_QUESTIONS || reasons > MAXIMUM_SUSPICION_REASONS) break;
    kept.push(item);
  }
  return kept;
}

/** The most paths one witness binds, over its objects, references, and directories. */
export const MAXIMUM_FRESHNESS_DEPENDENCY_PATHS = 256;

/** The objects a settlement compares exactly: those the judgment read, and those only referred to. */
function boundObjects(
  witness: DocumentFreshnessDependencyWitness,
): DocumentFreshnessDependencyWitness["objects"] {
  return [...witness.objects, ...(witness.references ?? [])];
}

/** Every path the witness binds, by its object or by being a file or a directory. */
export function documentFreshnessDependencyPaths(
  witness: DocumentFreshnessDependencyWitness,
): string[] {
  return [...boundObjects(witness).map((object) => object.path), ...(witness.directories ?? [])];
}

/** A lookup that ends with `/` finds an object only while the path is a directory. */
function directoryLookup(revision: string, path: string): string {
  return `${revision}:${path}/`;
}

/** The `revision:path` object lookups that compare the witness at one revision. */
export function documentFreshnessDependencyLookups(
  witness: DocumentFreshnessDependencyWitness,
  revision: string,
): string[] {
  return [
    ...boundObjects(witness).map((object) => `${revision}:${object.path}`),
    ...(witness.directories ?? []).map((path) => directoryLookup(revision, path)),
  ];
}

/** Bound objects are the same at the revision, and referenced directories are still directories. */
export function documentFreshnessDependencyObjectsMatch(
  witness: DocumentFreshnessDependencyWitness,
  objects: ReadonlyMap<string, string | null>,
  revision: string,
): boolean {
  return (
    boundObjects(witness).every(
      (object) => objects.get(`${revision}:${object.path}`) === object.objectName,
    ) &&
    (witness.directories ?? []).every(
      (path) => (objects.get(directoryLookup(revision, path)) ?? null) !== null,
    )
  );
}

export function documentFreshnessDependencyDigest(
  witness: DocumentFreshnessDependencyWitness,
): string {
  return sha256(canonicalJson(witness));
}

/**
 * Held candidates Lervo cannot finish under ADR-0561 and regenerates instead, as technical
 * recovery that never needs the owner: a record that waited for owner authority, and a held
 * candidate whose cross-check cannot be retried because it agreed already or its input is missing.
 * A partial apply stays committed; its commit remains in Git history.
 */
export function documentFreshnessCandidateNeedsRegeneration(
  candidate: DocumentFreshnessCandidateV1,
): boolean {
  if (candidate.rejection !== null) return false;
  // AGENTS.md invariant 5: user-owned hunks left after a partial apply are the suggestion.
  if (candidate.state === "partially_applied" && documentFreshnessUserOwnedChange(candidate))
    return false;
  if (candidate.state === "waiting_authority")
    return candidate.appliedHash === null && candidate.approval === null;
  if (candidate.state !== "verified_pending_cross_check" && candidate.state !== "partially_applied")
    return false;
  return (
    candidate.crossCheck !== "unavailable" ||
    candidate.crossCheckReview?.inputHash == null ||
    candidate.crossCheckReview.unavailableReason === "cross_check_input_unavailable"
  );
}

/** How long a review answers for a document whose files stay as they were. */
const ASSESSMENT_LIFETIME_MILLISECONDS = 365 * 86_400_000;

/** When time alone ends what a review answered. */
export function documentFreshnessAssessmentEndsAt({
  assessedAt,
}: Pick<DocumentFreshnessAssessmentV1, "assessedAt">): Date {
  return new Date(Date.parse(assessedAt) + ASSESSMENT_LIFETIME_MILLISECONDS);
}

/**
 * Whether the answer speaks of these bytes, under this policy, at this time, and of every connected
 * path. It says nothing yet of what those paths hold: `documentFreshnessDependencyObjectsMatch`
 * does. Exact semantic settlement never suppresses a missing reference or incomplete dependency set.
 */
export function documentFreshnessAssessmentCovers(input: {
  assessment: DocumentFreshnessAssessmentV1;
  documentHash: string;
  policyHash: string;
  connectedPaths: readonly string[];
  now: Date;
}): boolean {
  const a = input.assessment;
  const bound = new Set(documentFreshnessDependencyPaths(a.dependency));
  return (
    a.schemaVersion === 1 &&
    a.outcome === "verified_no_change" &&
    a.documentHash === input.documentHash &&
    a.dependency.policyHash === input.policyHash &&
    a.verificationContractHash === DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT &&
    a.dependency.verificationContractHash === DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT &&
    a.dependencyDigest === documentFreshnessDependencyDigest(a.dependency) &&
    a.reviewerIdentity.length > 0 &&
    bound.size <= MAXIMUM_FRESHNESS_DEPENDENCY_PATHS &&
    Date.parse(a.assessedAt) <= input.now.getTime() &&
    input.now < documentFreshnessAssessmentEndsAt(a) &&
    input.connectedPaths.every((path) => bound.has(path))
  );
}
