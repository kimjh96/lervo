import {
  documentFreshnessDependencyLookups,
  type DocumentFreshnessAssessmentV1,
} from "./document-freshness-assessment.js";
import { NORMALIZATION_RECORD_ROOT } from "./document-format-ownership.js";
import { DOCUMENT_PATHSPECS } from "./document-staleness-git.js";
import {
  inferConnectedPathCandidates,
  judgeDocumentStaleness,
  settledJudgment,
  type DocumentStalenessFinding,
  type StalenessJudgment,
  type StalenessQuestion,
} from "./document-staleness-judgment.js";
import type { DocumentTextFacts } from "./document-text-facts.js";
import type { JudgedStalenessGit } from "./kept-staleness-judgments.js";
import { compareScanPaths } from "./scan-priority.js";
import type { RepositoryKnowledgeScan } from "./types.js";

export const DOCUMENT_STALENESS_EVALUATOR = "lervo.document-staleness.v1" as const;
export const MAXIMUM_REPORTED_DOCUMENTS = 256;
export const MAXIMUM_EVALUATED_DOCUMENTS = 4096;

/**
 * Rebuildable staleness projection over every evaluated Markdown document. It contains only
 * repository-relative paths, revisions, and reason names, never document or source content.
 * `stale` and `unknown` are the stable seam for evidence-bound update candidates.
 */
export interface DocumentStalenessReport {
  coverage: RepositoryKnowledgeScan["coverage"];
  schemaVersion: 1;
  kind: "document_staleness.report";
  evaluator: typeof DOCUMENT_STALENESS_EVALUATOR;
  status: "observed" | "unavailable";
  currentRevision: string | null;
  evaluatedAt: string;
  /** When the next judgment changes by time alone; null when none does. Absent in an earlier record. */
  nextReviewDueAt?: string | null;
  counts: {
    documents: number;
    evaluated: number;
    current: number;
    stale: number;
    unknown: number;
    unevaluated: number;
  };
  stale: DocumentStalenessFinding[];
  unknown: DocumentStalenessFinding[];
  truncated: { stale: number; unknown: number };
}

export interface DocumentStalenessInput {
  coverage: RepositoryKnowledgeScan["coverage"];
  documents: ReadonlyArray<{
    path: string;
    facts: Pick<DocumentTextFacts, "textHash" | "references">;
  }>;
  normalizationRecords: ReadonlyArray<{ path: string; outputPaths: readonly string[] }>;
  /** True when a target is generated, ignored, or rebuildable and must not connect a document. */
  ignored: (target: string) => boolean;
  /** True when the repository root contains this first path segment. */
  topLevel: (segment: string) => boolean;
  /**
   * Names everything `ignored` and `topLevel` answer from. Without it every document is judged,
   * whatever an earlier lint kept.
   */
  connections?: string;
  git: JudgedStalenessGit;
  now: Date;
  assessments?: readonly DocumentFreshnessAssessmentV1[];
  assessmentPolicyHash?: string;
}

function emptyReport(
  status: DocumentStalenessReport["status"],
  now: Date,
  documents: number,
): DocumentStalenessReport {
  return {
    schemaVersion: 1 as const,
    kind: "document_staleness.report" as const,
    evaluator: DOCUMENT_STALENESS_EVALUATOR,
    coverage: "complete",
    status,
    currentRevision: null,
    evaluatedAt: now.toISOString(),
    nextReviewDueAt: null,
    counts: { documents, evaluated: 0, current: 0, stale: 0, unknown: 0, unevaluated: documents },
    stale: [],
    unknown: [],
    truncated: { stale: 0, unknown: 0 },
  };
}

type EvaluatedDocument = DocumentStalenessInput["documents"][number];

/** Every object the evaluation compares: each path at HEAD and where its document was verified. */
function revisionLookups(
  questions: readonly StalenessQuestion[],
  assessments: readonly DocumentFreshnessAssessmentV1[],
  head: string,
): string[] {
  const lookups = new Set<string>();
  for (const { dependency } of assessments)
    for (const lookup of documentFreshnessDependencyLookups(dependency, head)) lookups.add(lookup);
  for (const { path: document, verified, candidates } of questions) {
    if (verified === null || candidates.length === 0) continue;
    for (const path of [document, ...candidates]) {
      lookups.add(`${head}:${path}`);
      lookups.add(`${verified.revision}:${path}`);
    }
  }
  return [...lookups].sort();
}

/** The tracked normalization records that name a document as an output. */
type RecordsOfDocument = (path: string) => readonly string[];

function recordsOfDocuments(
  records: DocumentStalenessInput["normalizationRecords"],
): RecordsOfDocument {
  const byOutput = new Map<string, string[]>();
  for (const { path, outputPaths } of records)
    for (const output of outputPaths) {
      const named = byOutput.get(output);
      if (named === undefined) byOutput.set(output, [path]);
      else named.push(path);
    }
  return (path) => byOutput.get(path) ?? [];
}

function candidatesOf(
  { ignored, topLevel }: Pick<DocumentStalenessInput, "ignored" | "topLevel">,
  { path, facts }: EvaluatedDocument,
): string[] {
  return inferConnectedPathCandidates({ path, references: facts.references, ignored, topLevel });
}

/**
 * What to ask about each document. Its verified revision is the later of the last first-parent
 * commit that changed its bytes and the last commit that changed a tracked normalization record
 * naming it as an output.
 */
async function stalenessQuestions(
  input: DocumentStalenessInput,
  documents: readonly EvaluatedDocument[],
  recordsOf: RecordsOfDocument,
  head: string,
): Promise<StalenessQuestion[]> {
  const history = await input.git.latestPathRevisions(
    [...DOCUMENT_PATHSPECS, NORMALIZATION_RECORD_ROOT],
    { tip: head },
  );
  return documents.map(({ path, facts }) => {
    const changes = [path, ...recordsOf(path)]
      .map((changed) => history.get(changed))
      .filter((change) => change !== undefined)
      .sort((left, right) => left.order - right.order);
    return {
      path,
      textHash: facts.textHash,
      verified: changes[0] ?? null,
      candidates: candidatesOf(input, { path, facts }),
    };
  });
}

/**
 * Judges the documents an earlier lint did not, and keeps what each came to. One that a review
 * answered is judged every time, because the answer rests on more than these commits.
 */
async function judgeDocuments(
  input: DocumentStalenessInput,
  documents: readonly EvaluatedDocument[],
  head: string,
): Promise<StalenessJudgment[]> {
  const { git, now, connections, assessmentPolicyHash } = input;
  const assessments = new Map(
    // The first one of a document is the one that counts.
    [...(input.assessments ?? [])].reverse().map((item) => [item.documentPath, item]),
  );
  const kept = connections === undefined ? undefined : git.judgments;
  if (connections !== undefined) await kept?.under({ head, connections });
  const recordsOf = recordsOfDocuments(input.normalizationRecords);
  const known = documents.map((document) => {
    const { path, facts } = document;
    if (kept === undefined || assessments.has(path)) return null;
    return kept.known(
      {
        ...{ path, textHash: facts.textHash, records: recordsOf(path) },
        references: facts.references,
        candidates: () => candidatesOf(input, document),
      },
      now,
    );
  });
  const asked = documents.filter((_, position) => known[position] === null);
  if (asked.length === 0) return known.flatMap((judgment) => judgment ?? []);
  const questions = await stalenessQuestions(input, asked, recordsOf, head);
  const objects = await git.objectNames(
    revisionLookups(questions, [...assessments.values()], head),
  );
  const judged = questions.map((question): StalenessJudgment => {
    const assessment = assessments.get(question.path);
    const judgment = judgeDocumentStaleness({
      ...{ question, head, objects, now },
      ...(assessment === undefined || assessmentPolicyHash === undefined
        ? {}
        : { review: { assessment, policyHash: assessmentPolicyHash } }),
    });
    if (assessment === undefined && settledJudgment(judgment))
      kept?.learn({ ...question, records: recordsOf(question.path) }, judgment, now);
    return judgment;
  });
  const answers = judged.values();
  return known.map((judgment) => judgment ?? answers.next().value!);
}

function nextReviewDueAt(judgments: readonly StalenessJudgment[], now: Date): string | null {
  let next: number | null = null;
  for (const { reviewDueAt } of judgments) {
    if (reviewDueAt === null) continue;
    const due = Date.parse(reviewDueAt);
    if (due > now.getTime() && (next === null || due < next)) next = due;
  }
  return next === null ? null : new Date(next).toISOString();
}

/**
 * Evaluates every document against the snapshot at its verified revision. Uncommitted edits are not
 * evaluated.
 */
export async function evaluateRepositoryDocumentStaleness(
  input: DocumentStalenessInput,
): Promise<DocumentStalenessReport> {
  if (input.coverage !== "complete")
    return {
      ...emptyReport("unavailable", input.now, input.documents.length),
      coverage: "partial",
    };
  const documents = [...input.documents]
    .sort((left, right) => compareScanPaths(left.path, right.path))
    .slice(0, MAXIMUM_EVALUATED_DOCUMENTS);
  let head: string;
  let judgments: StalenessJudgment[];
  try {
    head = await input.git.headRevision();
    judgments = await judgeDocuments(input, documents, head);
  } catch {
    return emptyReport("unavailable", input.now, documents.length);
  }
  const findingsOf = (status: "stale" | "unknown"): DocumentStalenessFinding[] =>
    judgments.flatMap((judgment) => (judgment.status === status ? [judgment.finding] : []));
  const stale = findingsOf("stale");
  const unknown = findingsOf("unknown");
  const unevaluated = judgments.filter(({ status }) => status === "unevaluated").length;
  const evaluated = documents.length - unevaluated;
  return {
    schemaVersion: 1,
    kind: "document_staleness.report",
    evaluator: DOCUMENT_STALENESS_EVALUATOR,
    coverage: "complete",
    status: "observed",
    currentRevision: head,
    evaluatedAt: input.now.toISOString(),
    nextReviewDueAt: nextReviewDueAt(judgments, input.now),
    counts: {
      documents: documents.length,
      evaluated,
      current: evaluated - stale.length - unknown.length,
      stale: stale.length,
      unknown: unknown.length,
      unevaluated,
    },
    stale: stale.slice(0, MAXIMUM_REPORTED_DOCUMENTS),
    unknown: unknown.slice(0, MAXIMUM_REPORTED_DOCUMENTS),
    truncated: {
      stale: Math.max(0, stale.length - MAXIMUM_REPORTED_DOCUMENTS),
      unknown: Math.max(0, unknown.length - MAXIMUM_REPORTED_DOCUMENTS),
    },
  };
}
