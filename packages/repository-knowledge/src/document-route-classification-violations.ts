import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import type { DocumentRouteClassificationRequest } from "./document-route-classification-contract.js";
import { documentRouteClassificationId } from "./document-route-classification-store.js";
import type { DocumentRouteStateFiles } from "./document-route-state-files.js";

/**
 * ADR-0604: host-private record of route classification answers that broke their contract. A
 * malformed answer is never a verdict, so the documents stay pending; this record only makes them
 * visible as `classification_invalid` attention until a later answer classifies them. Each entry is
 * bound to the exact bytes and route set, so a changed document starts clean.
 */
export const documentRouteClassificationViolationStatePath =
  ".lervo/state/knowledge/document-route-classification-violations.json";
const MAXIMUM_VIOLATIONS = 4096;
const MAXIMUM_STATE_BYTES = 4 * 1024 * 1024;

export const DOCUMENT_ROUTE_CLASSIFICATION_VIOLATION_CODE = "knowledge_semantic_review_invalid";

export interface DocumentRouteClassificationViolation {
  schemaVersion: 1;
  classificationId: string;
  path: string;
  code: typeof DOCUMENT_ROUTE_CLASSIFICATION_VIOLATION_CODE;
  /** How many answers for these exact bytes and routes broke the contract. */
  count: number;
  requestDigest: string;
  firstObservedAt: string;
  lastObservedAt: string;
}

function validViolation(value: unknown): value is DocumentRouteClassificationViolation {
  const item = value as Partial<DocumentRouteClassificationViolation> | null;
  return (
    item !== null &&
    typeof item === "object" &&
    item.schemaVersion === 1 &&
    typeof item.classificationId === "string" &&
    typeof item.path === "string" &&
    item.code === DOCUMENT_ROUTE_CLASSIFICATION_VIOLATION_CODE &&
    Number.isInteger(item.count) &&
    item.count! >= 1 &&
    typeof item.requestDigest === "string" &&
    typeof item.firstObservedAt === "string" &&
    typeof item.lastObservedAt === "string"
  );
}

function knownState(value: unknown): value is { violations: unknown[] } {
  const state = value as { schemaVersion?: unknown; violations?: unknown } | null;
  return state?.schemaVersion === 1 && Array.isArray(state.violations);
}

function violationsOf(state: { violations: unknown[] }) {
  return new Map(
    state.violations.filter(validViolation).map((item) => [item.classificationId, item]),
  );
}

/**
 * For planning, which writes nothing: unreadable state yields no violation, so a document reads as
 * plainly pending. The classifier's next batch keeps such a file aside and names it.
 */
export async function loadDocumentRouteClassificationViolations(
  repositoryRoot: string,
): Promise<Map<string, DocumentRouteClassificationViolation>> {
  const path = resolve(repositoryRoot, documentRouteClassificationViolationStatePath);
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > MAXIMUM_STATE_BYTES) return new Map();
    const value = JSON.parse(await readFile(path, "utf8")) as unknown;
    return knownState(value) ? violationsOf(value) : new Map();
  } catch {
    return new Map();
  }
}

/** The counts a broken answer is added to, read before a batch is paid for as the verdicts are. */
export async function readDocumentRouteClassificationViolationsToKeep(
  files: DocumentRouteStateFiles,
): Promise<Map<string, DocumentRouteClassificationViolation>> {
  const state = await files.read(
    documentRouteClassificationViolationStatePath,
    MAXIMUM_STATE_BYTES,
    knownState,
  );
  return state === null ? new Map() : violationsOf(state as { violations: unknown[] });
}

/**
 * Counts one contract violation for every document of the request and keeps only entries still
 * bound to a live deferred document, so the state stays bounded by the current deferrals.
 */
export async function recordDocumentRouteClassificationViolation(input: {
  files: DocumentRouteStateFiles;
  request: DocumentRouteClassificationRequest;
  requestDigest: string;
  liveClassificationIds: ReadonlySet<string>;
  observedAt: Date;
}): Promise<DocumentRouteClassificationViolation[]> {
  const current = await readDocumentRouteClassificationViolationsToKeep(input.files);
  const observedAt = input.observedAt.toISOString();
  const recorded = input.request.documents.map((document) => {
    const classificationId = documentRouteClassificationId({
      subject: document.subject,
      path: document.path,
      contentHash: document.contentHash,
      routeSetDigest: input.request.routeSetDigest,
    });
    const prior = current.get(classificationId);
    const violation: DocumentRouteClassificationViolation = {
      schemaVersion: 1,
      classificationId,
      path: document.path,
      code: DOCUMENT_ROUTE_CLASSIFICATION_VIOLATION_CODE,
      count: (prior?.count ?? 0) + 1,
      requestDigest: input.requestDigest,
      firstObservedAt: prior?.firstObservedAt ?? observedAt,
      lastObservedAt: observedAt,
    };
    current.set(classificationId, violation);
    return violation;
  });
  const fresh = new Set(recorded.map((item) => item.classificationId));
  const kept = [...current.values()]
    .filter(
      (item) =>
        input.liveClassificationIds.has(item.classificationId) || fresh.has(item.classificationId),
    )
    .sort((left, right) => inOneOrder(right.lastObservedAt, left.lastObservedAt))
    .slice(0, MAXIMUM_VIOLATIONS)
    .sort((left, right) => inOneOrder(left.classificationId, right.classificationId));
  await input.files.replace(documentRouteClassificationViolationStatePath, MAXIMUM_STATE_BYTES, {
    schemaVersion: 1,
    violations: kept,
  });
  return recorded;
}
