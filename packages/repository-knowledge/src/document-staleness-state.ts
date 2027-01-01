import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  DOCUMENT_STALENESS_EVALUATOR,
  evaluateRepositoryDocumentStaleness,
  type DocumentStalenessInput,
  type DocumentStalenessReport,
} from "./document-staleness-evaluation.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { SettledAnswersUnreadError } from "./document-freshness-assessment-store.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { workingFreshnessAnswers } from "./document-freshness-assessment-working-state.js";

/** Rebuildable projection; never canonical and never tracked. */
export const documentStalenessStatePath = ".lervo/state/knowledge/document-staleness.json";
const MAXIMUM_STATE_BYTES = 4 * 1024 * 1024;

export type DocumentStalenessObservationMode = "evaluate" | "evaluate_and_record";

interface DocumentStalenessState {
  schemaVersion: 1;
  coordinate: string;
  report: DocumentStalenessReport;
}

function observationCoordinate(input: {
  coverage: DocumentStalenessReport["coverage"];
  retentionDigest: string | null;
  head: string;
  now: Date;
  documents: DocumentStalenessInput["documents"];
  normalizationRecords: DocumentStalenessInput["normalizationRecords"];
  assessmentHashes: string[];
  assessmentPolicyHash: string;
}): string {
  return sha256(
    canonicalJson({
      evaluator: DOCUMENT_STALENESS_EVALUATOR,
      assessmentHashes: input.assessmentHashes,
      assessmentPolicyHash: input.assessmentPolicyHash,
      head: input.head,
      coverage: input.coverage,
      retention: input.retentionDigest,
      // The review-interval signal depends on the UTC evaluation day.
      day: input.now.toISOString().slice(0, 10),
      documents: input.documents.map((document) => [document.path, document.facts.textHash]),
      normalizationRecords: input.normalizationRecords.map((record) => [
        record.path,
        [...record.outputPaths].sort(),
      ]),
    }),
  );
}

async function readState(root: string): Promise<DocumentStalenessState | null> {
  const path = resolve(root, documentStalenessStatePath);
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > MAXIMUM_STATE_BYTES) return null;
    const value = JSON.parse(await readFile(path, "utf8")) as Partial<DocumentStalenessState>;
    if (
      value.schemaVersion !== 1 ||
      typeof value.coordinate !== "string" ||
      value.report?.kind !== "document_staleness.report" ||
      value.report.evaluator !== DOCUMENT_STALENESS_EVALUATOR ||
      value.report.coverage !== "complete"
    )
      return null;
    return value as DocumentStalenessState;
  } catch {
    return null;
  }
}

async function writeState(root: string, state: DocumentStalenessState): Promise<void> {
  const path = resolve(root, documentStalenessStatePath);
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, `${JSON.stringify(state)}\n`, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * The last recorded report, for consumers such as evidence-bound update planning. Callers must
 * compare `currentRevision` with the revision they act on; a mismatch means the report is old.
 */
export async function readRecordedDocumentStalenessReport(
  repositoryRoot: string,
): Promise<DocumentStalenessReport | null> {
  return (await readState(resolve(repositoryRoot)))?.report ?? null;
}

/**
 * The coordinate of the recorded staleness reading and its revision: HEAD, the scan's document
 * hashes, the UTC day, coverage, and assessments. The ADR-0562 lifecycle uses it as its fence.
 */
export async function readRecordedDocumentStalenessCoordinate(
  repositoryRoot: string,
): Promise<{ coordinate: string; revision: string | null } | null> {
  const state = await readState(resolve(repositoryRoot));
  return state === null
    ? null
    : { coordinate: state.coordinate, revision: state.report.currentRevision };
}

/**
 * Returns the staleness report for the current documents, reusing the persisted projection when
 * its coordinate matches. Only `evaluate_and_record` writes, and only `.lervo/state/`.
 * `answersUnread` is why the settled answers could not be read, or null. The report is then judged
 * without them, so it may name documents they settle, and it is not recorded.
 */
export async function observeRepositoryDocumentStaleness(
  input: DocumentStalenessInput & {
    root: string;
    mode: DocumentStalenessObservationMode;
    /** ADR-0544 retention digest of the scan that supplied the documents. */
    retentionDigest?: string;
  },
): Promise<{ report: DocumentStalenessReport; answersUnread: string | null }> {
  const head = await input.git.headRevision().catch(() => null);
  const { assessmentRecords, answersUnread } = await workingFreshnessAnswers(input.root).then(
    (records) => ({ assessmentRecords: records, answersUnread: null }),
    (error: unknown) => {
      if (!(error instanceof SettledAnswersUnreadError)) throw error;
      return { assessmentRecords: [], answersUnread: error.reason };
    },
  );
  const assessmentPolicyHash = sha256(
    canonicalJson(await loadRepositoryKnowledgePolicy(input.root)),
  );
  // A recorded report stands for one text of every document, so an edit of any leaves it behind;
  // kept judgments answer for each document that did not change, and only a record needs its name.
  const coordinate =
    head === null ||
    answersUnread !== null ||
    (input.mode === "evaluate" && input.git.judgments !== undefined)
      ? null
      : observationCoordinate({
          coverage: input.coverage,
          retentionDigest: input.retentionDigest ?? null,
          head,
          now: input.now,
          documents: input.documents,
          normalizationRecords: input.normalizationRecords,
          assessmentHashes: assessmentRecords.map((item) => item.receiptHash).sort(),
          assessmentPolicyHash,
        });
  if (coordinate !== null) {
    const state = await readState(input.root);
    if (state?.coordinate === coordinate) return { report: state.report, answersUnread };
  }
  const report = await evaluateRepositoryDocumentStaleness({
    ...input,
    assessments: assessmentRecords.map((item) => item.assessment),
    assessmentPolicyHash,
  });
  if (
    input.mode === "evaluate_and_record" &&
    coordinate !== null &&
    report.status === "observed" &&
    report.coverage === "complete"
  )
    await writeState(input.root, { schemaVersion: 1, coordinate, report }).catch(() => undefined);
  return { report, answersUnread };
}
