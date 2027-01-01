import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { canonicalJson, sha256 } from "./integrity.js";
import {
  documentFreshnessDependencyDigest,
  MAXIMUM_FRESHNESS_DEPENDENCY_PATHS,
  type DocumentFreshnessAssessmentV1,
  type DocumentFreshnessQuestion,
} from "./document-freshness-assessment.js";
import { documentFreshnessAssessmentEventId } from "./document-freshness-event-identity.js";
import { MAXIMUM_SUSPICION_REASONS } from "./document-freshness-suspicion-queue.js";
import { isUnverifiableEvidence } from "./evidence-read-errors.js";
import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";
import { openReadOnlyProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { artifactUri } from "@lervo/storage-contract";

export const documentFreshnessAssessmentStatePath =
  ".lervo/state/knowledge/document-freshness-assessments.json";
const MAXIMUM_BYTES = 8 * 1024 * 1024;
/** The records kept, one for each answered document; a file with more is not one Lervo wrote. */
const MAXIMUM_KEPT_RECORDS = 4_096;
/** The files one answer may cite as its evidence; a record with more is left out. */
const MAXIMUM_CITED_EVIDENCE = 256;
/** The form of the file that holds the records; a reader takes no other. */
const KEPT_RECORDS_SCHEMA_VERSION = 1;
/** The event that proves one receipt. */
const ASSESSMENT_RECORDED = "document.freshness.assessment.recorded";
/** The events one read of the history holds while a damaged file is made again. */
const HISTORY_PAGE_EVENTS = 500;
const HASH = /^sha256:[a-f0-9]{64}$/u;
const relativePath = (path: unknown): path is string =>
  typeof path === "string" &&
  path.length > 0 &&
  path.length <= 1024 &&
  !path.startsWith("/") &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  !path.split("/").some((part) => part === ".." || part === "." || part === "");
const question = (value: DocumentFreshnessQuestion | null): boolean =>
  typeof value?.raisedAt === "string" &&
  Number.isFinite(Date.parse(value.raisedAt)) &&
  (value.findingDigest === undefined || HASH.test(value.findingDigest)) &&
  Array.isArray(value.reasons) &&
  value.reasons.length <= MAXIMUM_SUSPICION_REASONS &&
  value.reasons.every(
    (item) =>
      typeof item?.reason === "string" &&
      typeof item.target === "string" &&
      (item.via === null || typeof item.via === "string"),
  );
/** One settled answer and the hash of its receipt. */
export interface SettledFreshnessAnswer {
  receiptHash: string;
  assessment: DocumentFreshnessAssessmentV1;
}

/**
 * Whether the record's fields hold, its dependency digest is that of its own dependency, and its
 * receipt's hash is that of the answer's bytes.
 */
function wellFormedRecord(item: unknown): item is SettledFreshnessAnswer {
  const record = item as Partial<SettledFreshnessAnswer> | null;
  const a = record?.assessment;
  return (
    typeof record?.receiptHash === "string" &&
    HASH.test(record.receiptHash) &&
    a?.schemaVersion === 1 &&
    relativePath(a.documentPath) &&
    typeof a.documentHash === "string" &&
    HASH.test(a.documentHash) &&
    (a.answeredNames === undefined ||
      (Array.isArray(a.answeredNames) &&
        a.answeredNames.every((name) => typeof name === "string"))) &&
    (a.answeredQuestions === undefined ||
      (Array.isArray(a.answeredQuestions) && a.answeredQuestions.every(question))) &&
    typeof a.assessedRevision === "string" &&
    typeof a.assessedAt === "string" &&
    Number.isFinite(Date.parse(a.assessedAt)) &&
    a.outcome === "verified_no_change" &&
    typeof a.reviewerIdentity === "string" &&
    typeof a.verificationContractHash === "string" &&
    Array.isArray(a.dependency?.objects) &&
    a.dependency.objects.length <= MAXIMUM_FRESHNESS_DEPENDENCY_PATHS &&
    a.dependency.objects.every(
      (object) =>
        relativePath(object.path) &&
        (object.objectName === null || typeof object.objectName === "string"),
    ) &&
    (a.dependency.directories === undefined ||
      (Array.isArray(a.dependency.directories) &&
        a.dependency.directories.length <= MAXIMUM_FRESHNESS_DEPENDENCY_PATHS &&
        a.dependency.directories.every(relativePath))) &&
    (a.dependency.references === undefined ||
      (Array.isArray(a.dependency.references) &&
        a.dependency.references.length <= MAXIMUM_FRESHNESS_DEPENDENCY_PATHS &&
        a.dependency.references.every(
          (object) => relativePath(object.path) && typeof object.objectName === "string",
        ))) &&
    (a.dependency.unread === undefined ||
      (Array.isArray(a.dependency.unread) &&
        a.dependency.unread.every((path) => typeof path === "string"))) &&
    (a.dependency.listed === undefined ||
      (Array.isArray(a.dependency.listed) && a.dependency.listed.every(relativePath))) &&
    (a.dependency.question === undefined || question(a.dependency.question)) &&
    Array.isArray(a.dependency.evidence) &&
    a.dependency.evidence.length <= MAXIMUM_CITED_EVIDENCE &&
    a.dependency.evidence.every((item) => relativePath(item.path) && HASH.test(item.hash)) &&
    a.dependencyDigest === documentFreshnessDependencyDigest(a.dependency) &&
    sha256(canonicalJson(a)) === record.receiptHash
  );
}

/**
 * The settled answers, or whether their files still hold what they were given for, could not be
 * read. That is not the same as no answer (ADR-1117); `reason` is the code of why.
 */
export class SettledAnswersUnreadError extends Error {
  override readonly name = "SettledAnswersUnreadError";
  readonly code = "settled_answers_unreadable";
  readonly reason: string;
  constructor(cause: unknown) {
    super("The settled freshness answers could not be read.", { cause });
    const { code, name } = (cause ?? {}) as { code?: unknown; name?: unknown };
    const kind = typeof name === "string" ? name : typeof cause;
    // A process that failed carries its exit status as a number, which alone names nothing.
    this.reason =
      typeof code === "string" ? code : typeof code === "number" ? `${kind}:${code}` : kind;
  }
}

/**
 * The kept records, whose own bytes hold, before their history proves them. Null when the file was
 * read and is damaged, if only in one record. It rejects when it was not read.
 */
async function keptRecords(root: string): Promise<SettledFreshnessAnswer[] | null> {
  let text: string;
  try {
    const path = resolve(root, documentFreshnessAssessmentStatePath);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > MAXIMUM_BYTES) return null;
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let value: { schemaVersion?: unknown; records?: unknown } | null;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    return null;
  }
  if (
    value?.schemaVersion !== KEPT_RECORDS_SCHEMA_VERSION ||
    !Array.isArray(value.records) ||
    value.records.length > MAXIMUM_KEPT_RECORDS
  )
    return null;
  // One that does not hold was an answer too: leaving it out would lose it without a word.
  return value.records.every(wellFormedRecord) ? value.records : null;
}

/**
 * The answer a receipt holds, once its recorded event proves it in the history that recorded it.
 * Null when the event or the receipt is gone or altered; it rejects when either cannot be read.
 */
export async function provenFreshnessAnswer(
  history: Pick<ProjectStorage, "events" | "artifacts">,
  receiptHash: string,
): Promise<SettledFreshnessAnswer | null> {
  const event = history.events.get(documentFreshnessAssessmentEventId(receiptHash));
  if (event?.type !== ASSESSMENT_RECORDED || event.payload.receiptHash !== receiptHash) return null;
  const bytes = await history.artifacts.get(artifactUri(receiptHash)).catch((error: unknown) => {
    // A receipt that is gone or altered proves nothing; one that was not read is unknown.
    if (isUnverifiableEvidence(error)) return null;
    throw error;
  });
  if (bytes === null || sha256(bytes) !== receiptHash) return null;
  const record: unknown = {
    receiptHash,
    assessment: JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)),
  };
  return wellFormedRecord(record) &&
    event.payload.documentHash === record.assessment.documentHash &&
    event.payload.dependencyDigest === record.assessment.dependencyDigest
    ? record
    : null;
}

/** The answers of `receipts` that their event and receipt prove. It rejects when either is unread. */
async function provenAnswers(
  history: Pick<ProjectStorage, "events" | "artifacts">,
  receipts: readonly string[],
): Promise<SettledFreshnessAnswer[]> {
  const proven: SettledFreshnessAnswer[] = [];
  for (const receipt of receipts) {
    const answer = await provenFreshnessAnswer(history, receipt);
    if (answer !== null) proven.push(answer);
  }
  return proven;
}

/** Reads the history that proves the answers of `root`: a view holds files only, so its checkout's. */
async function withHistory<T>(root: string, read: (history: ProjectStorage) => Promise<T>) {
  const checkout = (await knowledgeStoreViewOf(root))?.checkoutRoot ?? root;
  const storage = await openReadOnlyProjectStorage(checkout);
  try {
    return await read(storage);
  } finally {
    await storage.close();
  }
}

/** The kept records their recorded event and receipt prove. It rejects when either cannot be read. */
async function provenRecords(
  root: string,
  records: readonly SettledFreshnessAnswer[],
): Promise<SettledFreshnessAnswer[]> {
  if (records.length === 0) return [];
  const receipts = records.map(({ receiptHash }) => receiptHash);
  return withHistory(root, (history) => provenAnswers(history, receipts));
}

/** The newest answer of each document that the recorded history proves, for a file that is damaged. */
function answersFromHistory(root: string): Promise<SettledFreshnessAnswer[]> {
  return withHistory(root, async (history) => {
    const newest = new Map<string, SettledFreshnessAnswer>();
    const page = { types: [ASSESSMENT_RECORDED], limit: HISTORY_PAGE_EVENTS };
    let events = history.events.list(page);
    while (events.length > 0) {
      const receipts = events.flatMap(({ payload }) =>
        "receiptHash" in payload && typeof payload.receiptHash === "string"
          ? [payload.receiptHash]
          : [],
      );
      for (const answer of await provenAnswers(history, receipts))
        newest.set(answer.assessment.documentPath, answer);
      events = history.events.list({ ...page, afterSeq: events.at(-1)!.seq });
    }
    return [...newest.values()];
  });
}

/**
 * What a new answer is kept beside. Answers whose history cannot be read now stay, since a reader
 * proves each one again (ADR-1117), and a damaged file is made again from the history. A file that
 * could not be read is no empty one: it rejects with `SettledAnswersUnreadError`, so the file stays.
 */
async function answersToKeep(root: string): Promise<SettledFreshnessAnswer[]> {
  let kept: SettledFreshnessAnswer[];
  try {
    const own = await keptRecords(root);
    if (own === null) return await answersFromHistory(root);
    kept = own;
  } catch (error) {
    throw new SettledAnswersUnreadError(error);
  }
  return provenRecords(root, kept).catch(() => kept);
}

/**
 * The settled answers (ADR-0494): one bounded projection of hash-bound canonical receipts. An entry
 * nothing proves is left out, and a damaged projection is read from the history itself. It rejects
 * with `SettledAnswersUnreadError` when the projection or its history could not be read.
 */
export async function settledFreshnessAnswers(root: string): Promise<SettledFreshnessAnswer[]> {
  try {
    const kept = await keptRecords(root);
    return await (kept === null ? answersFromHistory(root) : provenRecords(root, kept));
  } catch (error) {
    throw new SettledAnswersUnreadError(error);
  }
}

/** The settled answers, or null when they could not be read, for a caller that only needs to know that. */
export async function readSettledFreshnessAnswers(
  root: string,
): Promise<SettledFreshnessAnswer[] | null> {
  return settledFreshnessAnswers(root).catch(() => null);
}

/** ADR-1066: the removed code names an assessment of exactly these bytes answered. */
export function answeredCodeNames(
  records: readonly SettledFreshnessAnswer[],
  path: string,
  documentHash: string,
): string[] {
  return records.flatMap(({ assessment }) =>
    assessment.documentPath === path && assessment.documentHash === documentHash
      ? (assessment.answeredNames ?? [])
      : [],
  );
}

/** ADR-1125: the questions the assessment of exactly these bytes answered, its own first. */
export function answeredQuestions(
  records: readonly SettledFreshnessAnswer[],
  path: string,
  documentHash: string,
): DocumentFreshnessQuestion[] {
  return records.flatMap(({ assessment }) =>
    assessment.documentPath === path && assessment.documentHash === documentHash
      ? [
          ...(assessment.dependency.question === undefined ? [] : [assessment.dependency.question]),
          ...(assessment.answeredQuestions ?? []),
        ]
      : [],
  );
}

/** Keeps one answer. It rejects with `SettledAnswersUnreadError` where the kept ones were not read. */
export async function storeDocumentFreshnessAssessment(
  root: string,
  record: SettledFreshnessAnswer,
): Promise<void> {
  if (sha256(canonicalJson(record.assessment)) !== record.receiptHash)
    throw new Error("Freshness assessment receipt is invalid.");
  const records = (await answersToKeep(root)).filter(
    (item) => item.assessment.documentPath !== record.assessment.documentPath,
  );
  const retained = [];
  for (const item of records) {
    const stat = await lstat(resolve(root, item.assessment.documentPath)).catch(() => null);
    if (stat?.isFile() && !stat.isSymbolicLink()) retained.push(item);
  }
  retained.push(record);
  const bytes = canonicalJson({
    schemaVersion: KEPT_RECORDS_SCHEMA_VERSION,
    records: retained,
  });
  if (retained.length > MAXIMUM_KEPT_RECORDS || Buffer.byteLength(bytes) > MAXIMUM_BYTES)
    throw Object.assign(new Error("Freshness assessment capacity exceeded."), {
      code: "freshness_assessment_capacity",
    });
  const path = resolve(root, documentFreshnessAssessmentStatePath),
    temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
