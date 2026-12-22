import type { WorkstreamSnapshot } from "@lervo/schemas";

import { canonicalJson, sha256 } from "./integrity.js";

export type WorkstreamRepositoryHead = NonNullable<WorkstreamSnapshot["repositoryHead"]>;

/**
 * Write-time facts the service owns. Callers never supply them: the service observes the clock and
 * repository HEAD when it plans, and a stale plan is detected by the intent hash, not by these.
 */
export interface WorkstreamBookkeeping {
  recordedAt: string;
  repositoryHead: WorkstreamRepositoryHead | null;
}

/** Fields stamped by the service on every authored write; caller values are ignored. */
const STAMPED_FIELDS = ["updatedAt", "repositoryHead"] as const;

/** Fields carried from the current snapshot unless a caller asserts an equal value. */
export const CARRIED_FIELDS = ["schemaVersion", "workstreamId", "origin"] as const;

export function withoutStampedFields(value: Record<string, unknown>): Record<string, unknown> {
  const result = { ...value };
  for (const field of STAMPED_FIELDS) delete result[field];
  return result;
}

/**
 * Plan identity binds what the writer intends, not when it was observed, so a reviewed plan can
 * still be applied by a later invocation whose clock and HEAD observation differ.
 */
export function workstreamIntentHash(snapshot: WorkstreamSnapshot): string {
  return sha256(canonicalJson(withoutStampedFields(snapshot as Record<string, unknown>)));
}

export function stampWorkstreamBookkeeping(
  value: Record<string, unknown>,
  bookkeeping: WorkstreamBookkeeping,
): Record<string, unknown> {
  return {
    ...withoutStampedFields(value),
    updatedAt: bookkeeping.recordedAt,
    ...(bookkeeping.repositoryHead === null ? {} : { repositoryHead: bookkeeping.repositoryHead }),
  };
}

/**
 * Snapshot fields retired by ADR-0866. Snapshots written before it may carry them, so history still
 * validates and the history artifacts keep what they held. A change may carry the current value
 * unchanged or leave it out, never add or alter it; a derived revision leaves it out.
 */
export const RETIRED_FIELDS = ["notes", "droppedNoteCount"] as const;

export const NOTES_RETIRED =
  "Workstream notes are retired (ADR-0866); record a fact on its work record or in a document.";

/** True when a snapshot or change adds or alters a retired field instead of carrying or omitting it. */
export function changesRetiredFields(
  value: Record<string, unknown>,
  current: Record<string, unknown> | null,
): boolean {
  return RETIRED_FIELDS.some(
    (field) =>
      value[field] !== undefined &&
      value[field] !== null &&
      (current?.[field] === undefined ||
        canonicalJson(value[field]) !== canonicalJson(current[field])),
  );
}

export function withoutRetiredFields(value: Record<string, unknown>): Record<string, unknown> {
  const result = { ...value };
  for (const field of RETIRED_FIELDS) delete result[field];
  return result;
}
