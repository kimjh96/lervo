// A queued owner turn whose settlement needs stored content that did not open, such as a rule's
// profile while no file handle is left. The failure says nothing of the turn, so it is no failed
// attempt: the turn waits alone, with its assessment kept, while the others are settled.
import { parseInstructionCaptureAssessment } from "@lervo/repository-knowledge";

import type { CaptureTurnCall } from "./instruction-capture-kept-assessment.js";
import { writePrivate } from "./instruction-capture-private-file.js";
import {
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
  renewedCaptureExpiry,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import type { CoveredRuleUnknown } from "./instruction-capture-state.js";

const COVERING_RULE_OVER: CoveredRuleUnknown = "covered_rule_not_in_force";
const MINUTE_MILLISECONDS = 60_000;
/** A read that failed once often succeeds soon, and a try that fails again asks no model. */
const MAXIMUM_CONTENT_WAIT_MINUTES = 60;

/**
 * Why an assessed turn stays queued unsettled, with its assessment kept so that a later cycle calls
 * for no second one (ADR-0755). `waits`: stored content it needs did not open, by the failure's
 * code. `deferred`: a check it needs could not run now.
 */
export type PutOff = { waits: string } | { deferred: string };

export function isPutOff(outcome: unknown): outcome is PutOff {
  return (
    typeof outcome === "object" && outcome !== null && ("waits" in outcome || "deferred" in outcome)
  );
}

/** Records the put off turn as it waits now. A check that was reached had its content read. */
export async function putOffTurn(
  root: string,
  capture: QueuedInstructionCapture,
  outcome: PutOff,
  now: Date,
): Promise<QueuedInstructionCapture> {
  return "waits" in outcome
    ? waitForStoredContent(root, capture, outcome.waits, now)
    : endContentWait(root, capture);
}

/**
 * Whether the turn is assessed again. Its assessment called the words covered by a rule whose state
 * the catalog it read did not know, and that rule is over: the words state it again.
 */
export async function assessesAgain(
  root: string,
  capture: QueuedInstructionCapture,
  { call, rulesOfUnknownState }: CaptureTurnCall,
  outcome: unknown,
): Promise<boolean> {
  if (outcome !== COVERING_RULE_OVER || call.status !== "assessed") return false;
  const { coveredBy } = parseInstructionCaptureAssessment(call.value);
  if (coveredBy == null || !rulesOfUnknownState.includes(coveredBy)) return false;
  await endContentWait(root, capture);
  return true;
}

/** Puts the turn off, at most an hour, and keeps it from expiring meanwhile. */
async function waitForStoredContent(
  root: string,
  capture: QueuedInstructionCapture,
  cause: string,
  now: Date,
): Promise<QueuedInstructionCapture> {
  const tries = (capture.contentWait?.tries ?? 0) + 1;
  const minutes = Math.min(2 ** tries, MAXIMUM_CONTENT_WAIT_MINUTES);
  const next: QueuedInstructionCapture = {
    ...capture,
    expiresAt: renewedCaptureExpiry(now),
    nextAttemptAt: new Date(now.getTime() + minutes * MINUTE_MILLISECONDS).toISOString(),
    contentWait: { cause, since: capture.contentWait?.since ?? now.toISOString(), tries },
  };
  await writePrivate(root, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${capture.captureId}.json`, next);
  return next;
}

/** The turn as it is once the content opened. */
async function endContentWait(
  root: string,
  capture: QueuedInstructionCapture,
): Promise<QueuedInstructionCapture> {
  if (capture.contentWait === undefined) return capture;
  const { contentWait: _contentWait, nextAttemptAt: _nextAttemptAt, ...next } = capture;
  await writePrivate(root, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${capture.captureId}.json`, next);
  return next;
}

export interface CaptureContentWaits {
  queuedCount: number;
  since: string;
  /** How the reads failed, each once. */
  causes: string[];
}

/** The queued turns that wait for stored content to open, or null when none does. */
export function captureContentWaits(
  queue: readonly QueuedInstructionCapture[],
): CaptureContentWaits | null {
  const waits = queue.flatMap(({ contentWait }) => (contentWait === undefined ? [] : contentWait));
  if (waits.length === 0) return null;
  return {
    queuedCount: waits.length,
    since: waits.map(({ since }) => since).sort()[0]!,
    causes: [...new Set(waits.map(({ cause }) => cause))].sort(),
  };
}
