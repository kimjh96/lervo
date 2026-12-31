import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { canonicalJson, sha256 } from "./integrity.js";
import {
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
interface Record {
  receiptHash: string;
  assessment: DocumentFreshnessAssessmentV1;
}

/** Whether the record's fields hold and its receipt's hash is that of the answer's bytes. */
function wellFormedRecord(item: unknown): item is Record {
  const record = item as Partial<Record> | null;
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
    sha256(canonicalJson(a)) === record.receiptHash
  );
}

/** The kept records whose own bytes hold, before their history proves them; null when unreadable. */
async function keptRecords(root: string): Promise<Record[] | null> {
  let value: { schemaVersion?: unknown; records?: unknown };
  try {
    const path = resolve(root, documentFreshnessAssessmentStatePath);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAXIMUM_BYTES) return null;
    value = JSON.parse(await readFile(path, "utf8")) as typeof value;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
  if (
    value.schemaVersion !== KEPT_RECORDS_SCHEMA_VERSION ||
    !Array.isArray(value.records) ||
    value.records.length > MAXIMUM_KEPT_RECORDS
  )
    return null;
  return value.records.filter(wellFormedRecord);
}

/**
 * The answer a receipt holds, once its recorded event proves it in the history that recorded it.
 * Null when the event or the receipt is gone or altered; it rejects when either cannot be read.
 */
export async function provenFreshnessAnswer(
  history: Pick<ProjectStorage, "events" | "artifacts">,
  receiptHash: string,
): Promise<Record | null> {
  const event = history.events.get(documentFreshnessAssessmentEventId(receiptHash));
  if (
    event?.type !== "document.freshness.assessment.recorded" ||
    event.payload.receiptHash !== receiptHash
  )
    return null;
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

/** The kept records their recorded event and receipt prove. It rejects when either cannot be read. */
async function provenRecords(root: string, records: readonly Record[]): Promise<Record[]> {
  if (records.length === 0) return [];
  // A view holds files only: the history of what ran in it is its checkout's.
  const history = (await knowledgeStoreViewOf(root))?.checkoutRoot ?? root;
  const storage = await openReadOnlyProjectStorage(history);
  try {
    const verified: Record[] = [];
    for (const record of records) {
      const proven = await provenFreshnessAnswer(storage, record.receiptHash);
      if (proven !== null) verified.push(proven);
    }
    return verified;
  } finally {
    await storage.close();
  }
}

/**
 * The settled answers (ADR-0494): one bounded projection of hash-bound canonical receipts. An entry
 * nothing proves is left out. Null when the projection or its history could not be read, which is
 * not the same as no answer (ADR-1117).
 */
export async function readSettledFreshnessAnswers(root: string): Promise<Record[] | null> {
  try {
    const records = await keptRecords(root);
    return records === null ? null : await provenRecords(root, records);
  } catch {
    return null;
  }
}

/** The settled answers for a reader that asks or reports again without them: unread settles nothing. */
export async function readDocumentFreshnessAssessments(root: string): Promise<Record[]> {
  return (await readSettledFreshnessAnswers(root)) ?? [];
}

/** ADR-1066: the removed code names an assessment of exactly these bytes answered. */
export function answeredCodeNames(
  records: readonly Record[],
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
  records: readonly Record[],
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

export async function storeDocumentFreshnessAssessment(
  root: string,
  record: Record,
): Promise<void> {
  if (sha256(canonicalJson(record.assessment)) !== record.receiptHash)
    throw new Error("Freshness assessment receipt is invalid.");
  // ADR-1117: answers whose history cannot be read now stay; a reader proves each one again.
  const kept = (await readSettledFreshnessAnswers(root)) ?? (await keptRecords(root)) ?? [];
  const records = kept.filter(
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
