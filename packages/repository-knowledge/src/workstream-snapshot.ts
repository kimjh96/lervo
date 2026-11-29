import { validateSchema, type ValidationResult, type WorkstreamSnapshot } from "@lervo/schemas";

import { stableId } from "./integrity.js";
import {
  retainRecentNotes,
  stampWorkstreamBookkeeping,
  withoutStampedFields,
  type WorkstreamBookkeeping,
} from "./workstream-bookkeeping.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function pendingCoordinatesValid(snapshot: WorkstreamSnapshot): boolean {
  const decisions = snapshot.pendingDecisions ?? [];
  const approvals = snapshot.pendingApprovals ?? [];
  if (new Set(decisions.map((item) => item.decisionId)).size !== decisions.length) return false;
  if (new Set(approvals.map((item) => item.approvalId)).size !== approvals.length) return false;
  return decisions.every((item) => {
    const choiceIds = item.choices.map((choice) => choice.choiceId);
    return (
      new Set(choiceIds).size === choiceIds.length &&
      (item.recommendedChoiceId === null || choiceIds.includes(item.recommendedChoiceId))
    );
  });
}

function normalizedStartDraft(value: Record<string, unknown>): Record<string, unknown> {
  return {
    ...value,
    pendingDecisions: value.pendingDecisions ?? [],
    pendingApprovals: value.pendingApprovals ?? [],
  };
}

function snapshotIdentity(
  projectId: string,
  draft: Record<string, unknown>,
  predecessor: { workstreamId: string; contentHash: string } | null,
): { workstreamId: string } {
  const normalizedDraft = normalizedStartDraft(draft);
  return {
    workstreamId: stableId(
      "wks",
      predecessor === null
        ? { projectId, draft: normalizedDraft }
        : { projectId, draft: normalizedDraft, predecessor },
    ),
  };
}

const START_DRAFT_FIELDS = new Set([
  "schemaVersion",
  "status",
  "title",
  "objective",
  "nextActions",
  "blockers",
  "notes",
  "references",
  "pendingDecisions",
  "pendingApprovals",
  "updatedAt",
]);

/** Fields a caller may not supply because the service owns them. */
const SERVICE_SET_FIELDS = ["workstreamId", "revision", "origin"];

/** The problems a caller needs to locate, bounded so one bad draft cannot flood a blocker. */
const MAXIMUM_REPORTED_PROBLEMS = 3;

/** Bounds a caller-supplied field name echoed into a blocker. */
const MAXIMUM_REPORTED_NAME_LENGTH = 64;

/** A built start snapshot, or the first reason the draft was refused, phrased for the caller. */
export type StartDraftResult = { snapshot: WorkstreamSnapshot } | { problem: string };

function boundedList(items: string[], separator: string): string {
  const shown = items.slice(0, MAXIMUM_REPORTED_PROBLEMS);
  const more = items.length - shown.length;
  return `${shown.join(separator)}${more > 0 ? `${separator}${more} more` : ""}`;
}

function reportedName(name: string): string {
  return name.length > MAXIMUM_REPORTED_NAME_LENGTH
    ? `${name.slice(0, MAXIMUM_REPORTED_NAME_LENGTH)}…`
    : name;
}

function schemaProblem(errors: Extract<ValidationResult, { valid: false }>["errors"]): string {
  return boundedList(
    errors.map((error) => {
      const allowed = error.params.allowedValues;
      const choices = Array.isArray(allowed) ? ` (${allowed.join(", ")})` : "";
      const extra = error.params.additionalProperty;
      const field = typeof extra === "string" ? `: ${reportedName(extra)}` : "";
      return `${error.instancePath || "/"} ${error.message ?? "is invalid"}${field}${choices}`;
    }),
    "; ",
  );
}

function unsupportedFieldProblem(unsupported: string[]): string {
  const serviceSet = unsupported.some((key) => SERVICE_SET_FIELDS.includes(key))
    ? `; the service sets ${SERVICE_SET_FIELDS.join(", ")}`
    : "";
  return `unsupported field ${boundedList(unsupported.map(reportedName), ", ")}${serviceSet}`;
}

function validatedSnapshot(snapshot: Record<string, unknown>): StartDraftResult {
  const validation = validateSchema("workstreamSnapshot", snapshot);
  if (!validation.valid) return { problem: schemaProblem(validation.errors) };
  return pendingCoordinatesValid(snapshot as WorkstreamSnapshot)
    ? { snapshot: snapshot as WorkstreamSnapshot }
    : {
        problem:
          "pending decision or approval ids repeat, or a recommended choice is not one of its choices",
      };
}

/**
 * Without bookkeeping the draft is exact, including its caller-supplied `updatedAt`, which then
 * participates in identity. With bookkeeping the service stamps update time and HEAD, retains the
 * newest notes, and derives identity from the semantic draft alone so plan and apply agree.
 */
export function startDraftResult(
  projectId: string,
  value: unknown,
  predecessor: { workstreamId: string; contentHash: string } | null,
  bookkeeping: WorkstreamBookkeeping | null = null,
): StartDraftResult {
  if (!isRecord(value)) return { problem: "the draft is not a JSON object" };
  if (bookkeeping !== null) {
    const { droppedNoteCount: _callerDroppedCount, ...supplied } = withoutStampedFields(value);
    const retained = retainRecentNotes(supplied.notes, 0);
    const semantic = { ...supplied, notes: retained.notes };
    const exact = startDraftResult(
      projectId,
      { ...semantic, updatedAt: bookkeeping.recordedAt },
      predecessor,
    );
    if (!("snapshot" in exact)) return exact;
    const { workstreamId } = snapshotIdentity(projectId, semantic, predecessor);
    return validatedSnapshot(
      stampWorkstreamBookkeeping(
        {
          ...exact.snapshot,
          workstreamId,
          ...(retained.droppedNoteCount > 0 ? { droppedNoteCount: retained.droppedNoteCount } : {}),
        },
        bookkeeping,
      ),
    );
  }
  const unsupported = Object.keys(value).filter((key) => !START_DRAFT_FIELDS.has(key));
  if (unsupported.length > 0) return { problem: unsupportedFieldProblem(unsupported) };
  const normalizedDraft = normalizedStartDraft(value);
  return validatedSnapshot({
    ...normalizedDraft,
    ...snapshotIdentity(projectId, value, predecessor),
    revision: 1,
    origin: {
      kind: predecessor === null ? ("created" as const) : ("successor" as const),
      sourceArtifactId: null,
      sourceContentHash: null,
      sourcePathDigest: null,
      ...(predecessor === null
        ? {}
        : {
            predecessorWorkstreamId: predecessor.workstreamId,
            predecessorSnapshotContentHash: predecessor.contentHash,
          }),
    },
  });
}

/** Creates the same exact-hash successor snapshot without changing the default selection. */
export function createWorkstreamSuccessorSnapshot(input: {
  projectId: string;
  draft: unknown;
  predecessor: { workstreamId: string; contentHash: string };
}): WorkstreamSnapshot | null {
  const result = startDraftResult(input.projectId, input.draft, input.predecessor);
  return "snapshot" in result ? result.snapshot : null;
}
