import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  canonicalJson,
  sha256,
  documentFreshnessHeld,
  DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
  documentFreshnessPriorityClass,
  orderDocumentFreshnessFindings,
  type DocumentFreshnessTurns,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessDebt,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessHold,
  type DocumentFreshnessObservation,
  type DocumentFreshnessPolicy,
  type DocumentFreshnessSummary,
  type PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";

import { convergenceEvaluationContract } from "./evaluation-contract.js";
import { readCommittedBlobHashes } from "./committed-blob-hashes.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";
import { freshnessUserOwnedBytes } from "./freshness-user-owned-bytes.js";

const execute = promisify(execFile);
const RECENT_APPLY_MILLISECONDS = 24 * 3_600_000;
/**
 * The freshness stage's fence: HEAD, the working-tree status, the caller's inputs, and the identity
 * of this runtime's evaluation logic (ADR-0485), the hash of the installed runtime bundle. A
 * release that changes those bytes runs the stage once, so new behavior such as ADR-0631's reverse
 * header lines starts at the release instead of the next repository change or UTC day.
 */
export async function observationKey(root: string, input: unknown): Promise<string | null> {
  try {
    const [head, status] = await Promise.all(
      [
        ["rev-parse", "HEAD"],
        ["status", "--porcelain=v2", "-z", "--untracked-files=all"],
      ].map(
        async (args) =>
          (
            await execute("git", ["--no-optional-locks", "-C", root, ...args], {
              maxBuffer: 64 * 1024 * 1024,
            })
          ).stdout,
      ),
    );
    return sha256(
      canonicalJson({
        head: head!.trim(),
        status: sha256(status!),
        logic: convergenceEvaluationContract(),
        input,
      }),
    );
  } catch {
    return null;
  }
}

/**
 * The key the stage compares before a cycle and keeps after one; both must digest the same inputs,
 * or an unchanged repository runs the stage every cycle.
 */
export async function stageFence(
  root: string,
  input: {
    policy: DocumentFreshnessPolicy;
    day: string;
    holds: readonly DocumentFreshnessHold[];
    candidates: readonly DocumentFreshnessCandidateV1[];
  },
): Promise<string | null> {
  return observationKey(root, {
    policy: input.policy,
    evidenceContract: DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
    // Stored suggestions reopen when this root starts proposing user-owned bytes.
    ...(await freshnessUserOwnedBytes(root)),
    day: input.day,
    holds: input.holds.map((hold) => [hold.findingDigest, hold.until]),
    candidates: input.candidates.map((candidate) => [
      candidate.candidateId,
      candidate.state,
      candidate.updatedAt,
    ]),
  });
}

export async function workingBytes(root: string, path: string): Promise<Buffer | null> {
  try {
    const stat = await lstat(resolve(root, path));
    return stat.isFile() ? await readFile(resolve(root, path)) : null;
  } catch {
    return null;
  }
}

/**
 * The observed findings whose documents match their committed bytes, in priority order, with each
 * finding's first-seen time and its document's bytes. Uncommitted edits belong to whoever is
 * editing; such a document waits until they settle. Null when Git did not give the committed bytes:
 * which documents are being edited is then unknown, so none may be left out as if it were.
 */
export async function prioritizeCommittedFindings(input: {
  root: string;
  findings: readonly DocumentFreshnessFindingV1[];
  firstSeenBefore: Record<string, string>;
  policy: Pick<DocumentFreshnessPolicy, "safetyPatterns">;
  now: Date;
  turns: DocumentFreshnessTurns;
}) {
  const firstSeen: Record<string, string> = {};
  const contents = new Map<string, Buffer>();
  const prioritized: PrioritizedDocumentFreshnessFinding[] = [];
  // Every cycle of a turn orders its findings, so Git starts once for all of them (ADR-1205).
  const committed = await readCommittedBlobHashes(
    input.root,
    "HEAD",
    input.findings.map(({ documentPath }) => documentPath),
  );
  if (committed === null) return null;
  for (const finding of input.findings) {
    const bytes = await workingBytes(input.root, finding.documentPath);
    if (bytes === null || sha256(bytes) !== committed.get(finding.documentPath)) continue;
    const detectedAt = input.firstSeenBefore[finding.findingDigest] ?? input.now.toISOString();
    firstSeen[finding.findingDigest] = detectedAt;
    const timed = { ...finding, detectedAt };
    contents.set(finding.documentPath, bytes);
    prioritized.push({
      finding: timed,
      priorityClass: documentFreshnessPriorityClass({
        finding: timed,
        content: bytes.toString("utf8"),
        policy: input.policy,
      }),
    });
  }
  return { firstSeen, contents, ordered: orderDocumentFreshnessFindings(prioritized, input.turns) };
}

const MAXIMUM_SUMMARY_DEBT = 8;

/** The oldest Lervo debt entries the owner surfaces render, with no candidate identifiers. */
export function freshnessDebtSummary(
  debt: readonly DocumentFreshnessDebt[],
): NonNullable<DocumentFreshnessSummary["debt"]> {
  return debt.slice(0, MAXIMUM_SUMMARY_DEBT).map((entry) => ({
    documentPath: entry.documentPath,
    reason: entry.reason,
    since: entry.since,
  }));
}

export function summarize(input: {
  findings: readonly PrioritizedDocumentFreshnessFinding[];
  candidates: readonly DocumentFreshnessCandidateV1[];
  blocked: boolean;
  debt: readonly DocumentFreshnessDebt[];
  now: Date;
}): DocumentFreshnessSummary {
  const safety = input.findings.filter((entry) => entry.priorityClass === "safety");
  return {
    staleCount: input.findings.length,
    safetyCount: safety.length,
    firstSafetyPath: safety[0]?.finding.documentPath ?? null,
    awaitingReviewCount: input.candidates.filter(documentFreshnessHeld).length,
    appliedRecentPaths: input.candidates
      .filter(
        (candidate) =>
          (candidate.state === "applied" || candidate.state === "partially_applied") &&
          input.now.getTime() - Date.parse(candidate.updatedAt) < RECENT_APPLY_MILLISECONDS &&
          candidate.acknowledgedAt === null,
      )
      .map((candidate) => candidate.documentPath)
      .slice(0, 8),
    blocked: input.blocked,
    debt: freshnessDebtSummary(input.debt),
  };
}

/**
 * ADR-0598: what a cycle event reports, without the cycle identity and time. Two cycles with the
 * same digest told the event log the same thing.
 */
export function freshnessOutcomeDigest(payload: Record<string, unknown>): string {
  const { cycleId: _cycleId, occurredAt: _occurredAt, ...outcome } = payload;
  return sha256(canonicalJson(outcome));
}

/**
 * ADR-0598 generalizes ADR-0580: a cycle that admitted, generated, verified, applied, and spent
 * nothing over the same findings records an event only when its outcome differs from the last
 * recorded one. Otherwise the event would only move the head, and a stage reopened by a debt it
 * cannot afford would append the same event every cycle.
 */
export function freshnessCycleNewsworthy(input: {
  previous: Pick<FreshnessCycleState, "findingsDigest" | "lastOutcomeDigest">;
  findingsDigest: string | null;
  outcomeDigest: string;
  outcome: Parameters<typeof deferredWithoutProgress>[0] & { admittedCount: number };
}): boolean {
  if (input.findingsDigest !== input.previous.findingsDigest) return true;
  if (deferredWithoutProgress(input.outcome)) return false;
  const progress =
    input.outcome.admittedCount > 0 ||
    input.outcome.candidateCount > 0 ||
    input.outcome.verifiedCount > 0 ||
    input.outcome.appliedCount > 0 ||
    input.outcome.tokensObserved > 0;
  return progress || input.outcomeDigest !== (input.previous.lastOutcomeDigest ?? null);
}

/**
 * ADR-0580: a deferral that spent, generated, verified, and applied nothing has no news to record.
 * Its cycle event would only move the event head, waking the resident and changing its fence, so
 * a deferral repeated while the owner works or a provider is paused became a loop.
 */
export function deferredWithoutProgress(outcome: {
  deferred: string | null;
  candidateCount: number;
  verifiedCount: number;
  appliedCount: number;
  tokensObserved: number;
}): boolean {
  return (
    outcome.deferred !== null &&
    outcome.candidateCount === 0 &&
    outcome.verifiedCount === 0 &&
    outcome.appliedCount === 0 &&
    outcome.tokensObserved === 0
  );
}

/**
 * ADR-0791: page answers of findings this cycle still observed, at most one per finding, as an
 * additive state field that is absent when no finding has any.
 */
export function activePageAnswers(
  pageAnswers: FreshnessCycleState["pageAnswers"],
  ordered: ReadonlyArray<{ finding: { findingDigest: string } }>,
): Pick<FreshnessCycleState, "pageAnswers"> {
  const kept = ordered.flatMap(({ finding }) => {
    const answers = pageAnswers?.[finding.findingDigest];
    return answers === undefined ? [] : [[finding.findingDigest, answers] as const];
  });
  return kept.length === 0 ? {} : { pageAnswers: Object.fromEntries(kept) };
}

/**
 * Evidence recovery of findings this cycle still observed, and of the questions it asked a smaller
 * one in place of (ADR-1125), without which they would be asked again. The newest `maximum` stay.
 */
export function activeEvidenceRecovery(
  recovery: NonNullable<FreshnessCycleState["evidenceRecovery"]>,
  active: ReadonlySet<string>,
  narrowed: ReadonlySet<string>,
  maximum: number,
): NonNullable<FreshnessCycleState["evidenceRecovery"]> {
  return Object.fromEntries(
    Object.entries(recovery)
      .filter(([recoveryKey]) => active.has(recoveryKey) || narrowed.has(recoveryKey))
      .map(([recoveryKey, { narrowed: _earlier, ...item }]) => [
        recoveryKey,
        active.has(recoveryKey) ? item : { ...item, narrowed: true as const },
      ])
      .slice(-maximum),
  );
}

/** What the cycle state keeps of what an observation could not say, for `status` to show. */
export function observationHealth(
  observation: DocumentFreshnessObservation,
): Pick<DocumentFreshnessObservation, "suspicionQueue" | "codeNames" | "pathHistory"> {
  return {
    // ADR-0716: the resident check, capacity drops, and unchecked changes behind the queue.
    suspicionQueue: observation.suspicionQueue,
    codeNames: observation.codeNames,
    pathHistory: observation.pathHistory,
  };
}

/**
 * Whether the cycle left nothing for the next one. A deferred call, findings left by the per-cycle
 * count, a pending cross-check, a cross-check disagreement (whose finding regenerates once), and
 * documents whose names are not dated yet (ADR-1066) or whose history is half read (ADR-1152) keep the
 * stage running, and so does a question given up now, in whose place the next observation may raise
 * a smaller one (ADR-1125). A finding closed from its receipt may have stood before another question
 * of its document (ADR-1148).
 */
export function nothingLeftToRun(cycle: {
  deferred: string | null;
  admission: { skippedForCycleLimit: number };
  crossChecks: { pending: boolean; disagreements: number };
  findingWork: { disagreements: number; standbyTaken: number; givenUp: number };
  observation: Pick<DocumentFreshnessObservation, "codeNames" | "pathHistory">;
  closed: number;
}): boolean {
  const { codeNames, pathHistory } = cycle.observation;
  const namesWait = codeNames?.status === "read" && codeNames.waitingDocuments > 0;
  const historyLeft = pathHistory?.status === "reading" && pathHistory.waitingDocuments > 0;
  return (
    cycle.deferred === null &&
    cycle.admission.skippedForCycleLimit - cycle.findingWork.standbyTaken === 0 &&
    !cycle.crossChecks.pending &&
    !namesWait &&
    !historyLeft &&
    cycle.closed === 0 &&
    cycle.findingWork.givenUp === 0 &&
    cycle.crossChecks.disagreements + cycle.findingWork.disagreements === 0
  );
}
