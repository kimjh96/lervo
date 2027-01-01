import { storedAnswerRefusal, type AnswerRefusal } from "./answer-refusal.js";
import {
  refusedByEarlierLogic,
  storedVerificationRefusal,
  type VerificationRefusal,
} from "./verification-refusal.js";

/** How many reasons a rejected or parked source keeps. */
export const MAXIMUM_REASONS = 4;
const MAXIMUM_REASON_LENGTH = 1_024;

/**
 * `lifecycle` (ADR-0485) parks one exact reviewed lifecycle plan: its `path` is the closed plan kind
 * and its `contentHash` the plan hash, so a changed plan is reviewed again.
 */
export type ParkedSourceStage = "canonical" | "normalization" | "lifecycle";

/**
 * `review_rejected`: bounded regeneration with the reviewer's reasons was exhausted.
 * `verification_failed` (ADR-0920): bounded regeneration was exhausted and the repository's own
 * verification refused at least one rewrite. New Lervo logic readmits it.
 * `answer_refused` (ADR-0952): bounded regeneration was exhausted and Lervo's answer contract refused
 * at least one rewrite, while the repository's verification refused none. New Lervo logic readmits it.
 * `owner_decision`: written only by versions before ADR-0561, which parked a source its generator
 * could not decide as an owner decision; it now parses as Lervo debt like `review_rejected`.
 * `target_diverged` (ADR-0530): an approved draft's integration-target bytes differ from the
 * reviewed preimage, so integrating it would replace bytes nobody reviewed.
 * `layout_capacity_exceeded`: the approved batch cannot fit the projected document layout.
 * `user_owned_content` (ADR-0561, AGENTS.md invariant 5): a reviewed lifecycle plan rewrites
 * user-owned bytes outside the delegated roots, so Lervo never applies it on its own.
 * `proposal_declined` (ADR-1213): a lifecycle plan writes only what an agent declined for these
 * committed bytes, so applying it in the knowledge view proposes nothing.
 */
export type ParkedSourceReason =
  | "review_rejected"
  | "verification_failed"
  | "answer_refused"
  | "owner_decision"
  | "target_diverged"
  | "layout_capacity_exceeded"
  | "user_owned_content"
  | "proposal_declined";

/**
 * One draft target whose integration-ref bytes held a `target_diverged` source parked, with the
 * three byte states that decided it: the ref, `HEAD`, and the reviewed working-tree preimage.
 */
export interface ParkedTargetObservation {
  ref: string;
  path: string;
  observedHash: string | null;
  headHash: string | null;
  preimageHash: string | null;
}

export interface ParkedConvergenceSource {
  stage: ParkedSourceStage;
  path: string;
  contentHash: string;
  reason: ParkedSourceReason;
  attempts: number;
  reasons: string[];
  /** `target_diverged` only: the source is readmitted once any of these target bytes change. */
  targets?: ParkedTargetObservation[];
  /** Capacity policy, routes, and observed counts; source edits also readmit this source. */
  layoutCapacityHash?: string;
  /** `verification_failed` only: which logic judged the refusal, and the command that failed. */
  verification?: VerificationRefusal;
  /** `answer_refused` only: which logic refused the answers. */
  answer?: AnswerRefusal;
}

const PARKED_REASONS: ReadonlySet<unknown> = new Set([
  "review_rejected",
  "verification_failed",
  "answer_refused",
  "owner_decision",
  "target_diverged",
  "layout_capacity_exceeded",
  "user_owned_content",
  "proposal_declined",
]);
const MAXIMUM_PARKED_TARGETS = 8;

function parkedTargets(value: unknown): ParkedTargetObservation[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAXIMUM_PARKED_TARGETS)
    return null;
  const digest = (hash: unknown): hash is string | null =>
    hash === null || (typeof hash === "string" && /^sha256:[a-f0-9]{64}$/u.test(hash));
  const targets = value.map((item: Partial<ParkedTargetObservation> | null) =>
    item !== null &&
    typeof item === "object" &&
    typeof item.ref === "string" &&
    item.ref.startsWith("refs/") &&
    typeof item.path === "string" &&
    digest(item.observedHash) &&
    digest(item.headHash) &&
    digest(item.preimageHash)
      ? {
          ref: item.ref,
          path: item.path,
          observedHash: item.observedHash,
          headHash: item.headHash,
          preimageHash: item.preimageHash,
        }
      : null,
  );
  return targets.every((item) => item !== null) ? targets : null;
}

/** Reviewer text stays private and bounded; it guides regeneration and names the parked cause. */
export function boundedReviewReasons(reasons: readonly string[]): string[] {
  return reasons
    .map((reason) => reason.trim().slice(0, MAXIMUM_REASON_LENGTH))
    .filter((reason) => reason.length > 0)
    .slice(-MAXIMUM_REASONS);
}

function parkedSource(value: unknown): ParkedConvergenceSource | null {
  const item = value as Partial<ParkedConvergenceSource> | null;
  if (
    item === null ||
    typeof item !== "object" ||
    (item.stage !== "canonical" && item.stage !== "normalization" && item.stage !== "lifecycle") ||
    typeof item.path !== "string" ||
    typeof item.contentHash !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(item.contentHash) ||
    !PARKED_REASONS.has(item.reason) ||
    !Number.isSafeInteger(item.attempts) ||
    !Array.isArray(item.reasons) ||
    !item.reasons.every((reason) => typeof reason === "string")
  )
    return null;
  const targets = item.reason === "target_diverged" ? parkedTargets(item.targets) : null;
  if (item.reason === "target_diverged" && targets === null) return null;
  if (
    item.reason === "layout_capacity_exceeded" &&
    (item.stage !== "canonical" ||
      typeof item.layoutCapacityHash !== "string" ||
      !/^sha256:[a-f0-9]{64}$/u.test(item.layoutCapacityHash))
  )
    return null;
  const verification =
    item.reason === "verification_failed" ? storedVerificationRefusal(item.verification) : null;
  if (
    item.reason === "verification_failed" &&
    (item.stage !== "normalization" || verification === null)
  )
    return null;
  const answer = item.reason === "answer_refused" ? storedAnswerRefusal(item.answer) : null;
  if (item.reason === "answer_refused" && (item.stage !== "normalization" || answer === null))
    return null;
  return {
    stage: item.stage,
    path: item.path,
    contentHash: item.contentHash,
    reason: item.reason!,
    attempts: item.attempts!,
    reasons: boundedReviewReasons(item.reasons),
    ...(targets === null ? {} : { targets }),
    ...(item.reason === "layout_capacity_exceeded"
      ? { layoutCapacityHash: item.layoutCapacityHash }
      : {}),
    ...(verification === null ? {} : { verification }),
    ...(answer === null ? {} : { answer }),
  };
}

/** Every valid parked source of stored state; anything else in it is dropped. */
export function parkedSources(value: unknown): ParkedConvergenceSource[] {
  return Array.isArray(value) ? value.map(parkedSource).filter((item) => item !== null) : [];
}

/** Whether other logic made the refusal that parked it (ADR-0920, ADR-0952). */
export function judgedAnew({ verification, answer }: ParkedConvergenceSource): boolean {
  const refusal = verification ?? answer;
  return refusal !== undefined && refusedByEarlierLogic(refusal);
}
