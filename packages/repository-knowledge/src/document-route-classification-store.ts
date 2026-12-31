import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import {
  DOCUMENT_ROUTE_CLASSIFICATION_CONTRACT,
  DOCUMENT_ROUTE_CLASSIFICATION_TASK,
  type DocumentRouteClassificationRequest,
  type DocumentRouteOutcome,
  type DocumentRouteSubject,
  type DocumentRouteVerdict,
} from "./document-route-classification-contract.js";
import type { DocumentRouteStateFiles } from "./document-route-state-files.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";

/**
 * Host-private semantic classification evidence (ADR-0476). It is never canonical: the reviewed
 * move it enables is recorded in source lineage and the materialization event. A lost record
 * returns its document to the deferred state, and the verdict is paid for again.
 */
export const documentRouteClassificationStatePath =
  ".lervo/state/knowledge/document-route-classifications.json";
const MAXIMUM_RECORDS = 4096;
/** Reader and writer alike: 4,096 records of about 1 KiB and a rationale of 1,024 characters. */
const MAXIMUM_STATE_BYTES = 32 * 1024 * 1024;

export interface DocumentRouteClassificationRecord {
  schemaVersion: 1;
  classificationId: string;
  subject: DocumentRouteSubject;
  path: string;
  contentHash: string;
  taxonomyId: string;
  routeSetDigest: string;
  outcome: DocumentRouteOutcome;
  routeId: string | null;
  roleId: string | null;
  rationale: string;
  evidence: {
    basis: "semantic_provider";
    provider: "codex" | "claude";
    adapterId: string;
    contract: typeof DOCUMENT_ROUTE_CLASSIFICATION_CONTRACT;
    task: typeof DOCUMENT_ROUTE_CLASSIFICATION_TASK;
    requestDigest: string;
    responseDigest: string;
    /** The content-addressed provider observation, when the caller retained one. */
    observationArtifactHash: string | null;
  };
  classifiedAt: string;
}

export function documentRouteClassificationId(input: {
  subject: DocumentRouteSubject;
  path: string;
  contentHash: string;
  routeSetDigest: string;
}): string {
  return stableId("kdroute", input);
}

/** The digest a plan move cites so the exact classification it relied on stays auditable. */
export function documentRouteClassificationDigest(
  record: DocumentRouteClassificationRecord,
): string {
  return sha256(canonicalJson(record));
}

function validRecord(value: unknown): value is DocumentRouteClassificationRecord {
  const record = value as Partial<DocumentRouteClassificationRecord> | null;
  return (
    record !== null &&
    typeof record === "object" &&
    record.schemaVersion === 1 &&
    typeof record.path === "string" &&
    typeof record.contentHash === "string" &&
    typeof record.routeSetDigest === "string" &&
    (record.subject === "document" ||
      record.subject === "decision" ||
      record.subject === "instruction") &&
    record.classificationId ===
      documentRouteClassificationId({
        subject: record.subject,
        path: record.path,
        contentHash: record.contentHash,
        routeSetDigest: record.routeSetDigest,
      }) &&
    (record.outcome === "route"
      ? typeof record.routeId === "string" && record.roleId === null
      : record.outcome === "role"
        ? typeof record.roleId === "string" && record.routeId === null
        : (record.outcome === "retain_in_place" || record.outcome === "uncertain") &&
          record.routeId === null &&
          record.roleId === null) &&
    record.evidence?.basis === "semantic_provider" &&
    record.evidence.contract === DOCUMENT_ROUTE_CLASSIFICATION_CONTRACT
  );
}

function knownState(value: unknown): value is { records: unknown[] } {
  const state = value as { schemaVersion?: unknown; records?: unknown } | null;
  return state?.schemaVersion === 1 && Array.isArray(state.records);
}

function recordsOf(state: { records: unknown[] }) {
  // An entry of another contract is no evidence under this one, so leaving it out loses nothing.
  return new Map(state.records.filter(validRecord).map((item) => [item.classificationId, item]));
}

/**
 * For planning, which writes nothing: unreadable evidence yields no record, so a document defers
 * instead of routing. The classifier's next batch keeps such a file aside and names it.
 */
export async function loadDocumentRouteClassifications(
  repositoryRoot: string,
): Promise<Map<string, DocumentRouteClassificationRecord>> {
  const path = resolve(repositoryRoot, documentRouteClassificationStatePath);
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > MAXIMUM_STATE_BYTES) return new Map();
    const value = JSON.parse(await readFile(path, "utf8")) as unknown;
    return knownState(value) ? recordsOf(value) : new Map();
  } catch {
    return new Map();
  }
}

export function createDocumentRouteClassificationRecords(input: {
  request: DocumentRouteClassificationRequest;
  requestDigest: string;
  verdicts: readonly DocumentRouteVerdict[];
  provider: "codex" | "claude";
  responseDigest: string;
  observationArtifactHash: string | null;
  classifiedAt: Date;
}): DocumentRouteClassificationRecord[] {
  return input.verdicts.map((verdict) => {
    const document = input.request.documents.find((item) => item.path === verdict.path)!;
    return {
      schemaVersion: 1,
      classificationId: documentRouteClassificationId({
        subject: document.subject,
        path: document.path,
        contentHash: document.contentHash,
        routeSetDigest: input.request.routeSetDigest,
      }),
      subject: document.subject,
      path: document.path,
      contentHash: document.contentHash,
      taxonomyId: input.request.taxonomyId,
      routeSetDigest: input.request.routeSetDigest,
      outcome: verdict.outcome,
      routeId: verdict.routeId,
      roleId: verdict.roleId,
      rationale: verdict.rationale,
      evidence: {
        basis: "semantic_provider",
        provider: input.provider,
        adapterId: `${input.provider}/no-capability-json`,
        contract: DOCUMENT_ROUTE_CLASSIFICATION_CONTRACT,
        task: DOCUMENT_ROUTE_CLASSIFICATION_TASK,
        requestDigest: input.requestDigest,
        responseDigest: input.responseDigest,
        observationArtifactHash: input.observationArtifactHash,
      },
      classifiedAt: input.classifiedAt.toISOString(),
    };
  });
}

/**
 * The verdicts a batch will be added to. The classifier reads them before it pays for a batch, so
 * a file that cannot be read or kept stops the batch while it is still free.
 */
export async function readDocumentRouteClassificationsToKeep(
  files: DocumentRouteStateFiles,
): Promise<Map<string, DocumentRouteClassificationRecord>> {
  const state = await files.read(
    documentRouteClassificationStatePath,
    MAXIMUM_STATE_BYTES,
    knownState,
  );
  return state === null ? new Map() : recordsOf(state as { records: unknown[] });
}

/**
 * Adds new records and keeps only those still bound to a live document, so the state stays
 * bounded by the repository's current deferred documents rather than by classification history.
 */
export async function recordDocumentRouteClassifications(input: {
  files: DocumentRouteStateFiles;
  records: readonly DocumentRouteClassificationRecord[];
  liveClassificationIds: ReadonlySet<string>;
}): Promise<void> {
  const current = await readDocumentRouteClassificationsToKeep(input.files);
  for (const record of input.records) current.set(record.classificationId, record);
  const kept = [...current.values()]
    .filter(
      (record) =>
        input.liveClassificationIds.has(record.classificationId) ||
        input.records.some((item) => item.classificationId === record.classificationId),
    )
    .sort((left, right) => inOneOrder(right.classifiedAt, left.classifiedAt))
    .slice(0, MAXIMUM_RECORDS)
    .sort((left, right) => inOneOrder(left.classificationId, right.classificationId));
  await input.files.replace(documentRouteClassificationStatePath, MAXIMUM_STATE_BYTES, {
    schemaVersion: 1,
    records: kept,
  });
}
