import type { WorkstreamSnapshot } from "@lervo/schemas";

import { canonicalJson } from "./integrity.js";
import {
  CARRIED_FIELDS,
  changesRetiredFields,
  NOTES_RETIRED,
  stampWorkstreamBookkeeping,
  withoutRetiredFields,
  withoutStampedFields,
  type WorkstreamBookkeeping,
} from "./workstream-bookkeeping.js";

/**
 * An authored workstream change. `snapshot` replaces every semantic field; `patch` is an RFC 7386
 * JSON merge patch over the current snapshot (objects merge, arrays replace, `null` deletes).
 */
export type WorkstreamChange =
  { kind: "snapshot"; value: unknown } | { kind: "patch"; value: unknown };

export interface WorkstreamRevisionBlocker {
  code:
    "invalid_patch" | "invalid_revision" | "identity_changed" | "origin_changed" | "notes_retired";
  message: string;
}

export interface WorkstreamRevisionDerivation {
  /** The complete desired snapshot candidate; schema validation remains the planner's job. */
  snapshot: Record<string, unknown> | null;
  /** Notes the current snapshot still carried; its artifact keeps them (ADR-0866). */
  retiredNoteCount: number;
  blockers: WorkstreamRevisionBlocker[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** RFC 7386 JSON Merge Patch. */
export function applyJsonMergePatch(target: unknown, patch: unknown): unknown {
  if (!isRecord(patch)) return patch;
  const result: Record<string, unknown> = isRecord(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else result[key] = applyJsonMergePatch(result[key], value);
  }
  return result;
}

function patchedContent(
  current: WorkstreamSnapshot,
  patch: unknown,
): { value: Record<string, unknown> | null; blockers: WorkstreamRevisionBlocker[] } {
  if (!isRecord(patch))
    return {
      value: null,
      blockers: [{ code: "invalid_patch", message: "A workstream patch must be a JSON object." }],
    };
  return { value: applyJsonMergePatch(current, patch) as Record<string, unknown>, blockers: [] };
}

/**
 * Derives the next revision from the verified current snapshot. The service owns revision,
 * update time, and observed HEAD; identity and origin are carried and may only be asserted
 * unchanged. Notes are retired (ADR-0866): a change may only carry the current snapshot's notes
 * back unchanged, never add or alter them, and the next revision no longer writes them. An
 * explicit revision is an optimistic-concurrency assertion of current + 1.
 */
export function deriveWorkstreamRevision(input: {
  current: WorkstreamSnapshot;
  change: WorkstreamChange;
  bookkeeping: WorkstreamBookkeeping;
}): WorkstreamRevisionDerivation {
  const { current, change } = input;
  const supplied =
    change.kind === "patch"
      ? patchedContent(current, change.value)
      : isRecord(change.value)
        ? { value: { ...change.value }, blockers: [] }
        : {
            value: null,
            blockers: [
              {
                code: "invalid_patch" as const,
                message: "A workstream snapshot must be a JSON object.",
              },
            ],
          };
  if (supplied.value === null)
    return { snapshot: null, retiredNoteCount: 0, blockers: supplied.blockers };
  const explicit = isRecord(change.value) ? change.value : {};
  const blockers: WorkstreamRevisionBlocker[] = [];
  if (changesRetiredFields(explicit, current) || explicit.appendNotes !== undefined)
    blockers.push({
      code: "notes_retired",
      message: NOTES_RETIRED,
    });
  if (explicit.revision !== undefined && explicit.revision !== current.revision + 1)
    blockers.push({
      code: "invalid_revision",
      message: `The supplied revision must be omitted or equal ${current.revision + 1}; the current revision is ${current.revision}.`,
    });
  if (
    explicit.workstreamId !== undefined &&
    canonicalJson(explicit.workstreamId) !== canonicalJson(current.workstreamId)
  )
    blockers.push({
      code: "identity_changed",
      message: "A workstream update cannot change workstreamId.",
    });
  if (
    explicit.origin !== undefined &&
    canonicalJson(supplied.value.origin) !== canonicalJson(current.origin)
  )
    blockers.push({
      code: "origin_changed",
      message: "A workstream update cannot rewrite origin evidence.",
    });
  const content = withoutStampedFields(supplied.value);
  for (const field of CARRIED_FIELDS) {
    if (field === "schemaVersion" && content.schemaVersion !== undefined) continue;
    content[field] = current[field];
  }
  content.revision = current.revision + 1;
  return {
    snapshot: stampWorkstreamBookkeeping(withoutRetiredFields(content), input.bookkeeping),
    retiredNoteCount: current.notes?.length ?? 0,
    blockers,
  };
}
