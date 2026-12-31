import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  sha256,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessDebt,
} from "@lervo/repository-knowledge";
import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";

import { DocumentFreshnessOperationError } from "./freshness-document-io.js";
import {
  heldFreshnessCandidates,
  type HeldFreshnessCandidate,
} from "./freshness-held-candidates.js";
import { knowledgeStoreViewInspectionRoot } from "./knowledge-store-view-inspection.js";
import { activeZeroSuccessHold, APPLIED_NOTICE_MILLISECONDS } from "./freshness-status-report.js";
import { materializationTransactionState } from "./materialization-transaction.js";

const MATERIALIZATION_HELD = Symbol("materialization_held");
import {
  listFreshnessCandidates,
  readFreshnessCandidate,
  readFreshnessCycleState,
  writeFreshnessCandidate,
} from "./freshness-state-store.js";

const MAXIMUM_LISTED = 64;

/**
 * Candidates Lervo still holds, oldest first, each with when its cross-check is retried. They are
 * for inspection only: Lervo finishes or regenerates them itself (ADR-0561).
 */
export async function listDocumentFreshnessReview(
  root: string,
  now: Date,
): Promise<HeldFreshnessCandidate[]> {
  const state = await knowledgeStoreViewInspectionRoot(root);
  const [cycle, candidates] = await Promise.all([
    readFreshnessCycleState(state),
    listFreshnessCandidates(state),
  ]);
  const held = await heldFreshnessCandidates({ root, candidates, budget: cycle.budget, now });
  return held
    .sort((left, right) => inOneOrder(left.detectedAt, right.detectedAt))
    .slice(0, MAXIMUM_LISTED);
}

async function sourceText(
  storage: Pick<ProjectStorage, "artifacts" | "paths">,
  candidate: DocumentFreshnessCandidateV1,
): Promise<Buffer | null> {
  if (candidate.beforeBytesRef !== null && candidate.operation === "edit")
    return Buffer.from(await storage.artifacts.get(candidate.beforeBytesRef));
  try {
    const path = resolve(storage.paths.repositoryRoot, candidate.documentPath);
    if (!(await lstat(path)).isFile()) return null;
    const bytes = await readFile(path);
    return sha256(bytes) === candidate.sourceHash ? bytes : null;
  } catch {
    return null;
  }
}

/** Unified diff of each hunk against the exact source bytes, for inspection. */
export async function renderDocumentFreshnessDiff(
  storage: Pick<ProjectStorage, "artifacts" | "paths">,
  candidate: DocumentFreshnessCandidateV1,
): Promise<string> {
  if (candidate.operation === "archive" && candidate.archive !== null)
    return [
      `--- a/${candidate.documentPath}`,
      `+++ b/${candidate.archive.targetPath}`,
      `+${candidate.archive.banner.trimEnd()}`,
      ...candidate.archive.inboundLinkRewrites.map(
        (rewrite) => `~ ${rewrite.path}:${rewrite.line} ${rewrite.from} -> ${rewrite.to}`,
      ),
    ].join("\n");
  const source = await sourceText(storage, candidate);
  if (source === null) return "(source bytes changed; the candidate will be superseded)";
  const verdicts = new Map(
    (candidate.crossCheckReview?.verdicts ?? []).map((verdict) => [verdict.hunkId, verdict]),
  );
  return candidate.hunks
    .map((hunk) => {
      const before = source.subarray(hunk.range.startByte, hunk.range.endByte).toString("utf8");
      const verdict = verdicts.get(hunk.hunkId);
      return [
        `--- a/${candidate.documentPath}`,
        `+++ b/${candidate.documentPath}`,
        `@@ ${hunk.hunkId} bytes ${hunk.range.startByte}-${hunk.range.endByte} ${hunk.changeClass} ${hunk.ownership}${hunkCrossCheckLabel(candidate, hunk.crossCheckRequired, verdict?.verdict)} @@`,
        ...before.split("\n").map((line) => `-${line}`),
        ...hunk.replacement.split("\n").map((line) => `+${line}`),
        ...hunk.claims.map(
          (claim) =>
            `# claim: ${claim.text} [${claim.evidence.map((item) => `${item.path}@${item.hash.slice(7, 19)}`).join(", ")}]`,
        ),
        ...(verdict === undefined ? [] : [`# cross-check ${verdict.verdict}: ${verdict.reason}`]),
      ].join("\n");
    })
    .join("\n");
}

/** Per-hunk Tier 0 label: the reviewer's verdict, or why the hunk has none. */
function hunkCrossCheckLabel(
  candidate: DocumentFreshnessCandidateV1,
  required: boolean,
  verdict: "agree" | "disagree" | undefined,
): string {
  if (verdict !== undefined) return ` cross-check-${verdict}`;
  if (!required) return "";
  if (candidate.crossCheckReview?.status === "pending") return " cross-check-pending";
  return " cross-check-unavailable";
}

/**
 * Attention sources: held candidates, unacknowledged applies from the last 24 hours, the active
 * zero-success hold, and Lervo debt, read where the stage writes them. None of them is owner work
 * (ADR-0561).
 */
export async function documentFreshnessAttentionSources(
  root: string,
  now: Date,
): Promise<{
  held: HeldFreshnessCandidate[];
  applied: DocumentFreshnessCandidateV1[];
  zeroSuccessHold: { since: string; until: string; attempts: number } | null;
  debt: DocumentFreshnessDebt[];
  /** ADR-0604: a provider whose no-change reviews are paused for reporting no usage. */
  usageUnavailable: { provider: string; count: number; since: string; until: string } | null;
}> {
  const state = await knowledgeStoreViewInspectionRoot(root);
  const [cycle, candidates] = await Promise.all([
    readFreshnessCycleState(state),
    listFreshnessCandidates(state),
  ]);
  const hold = activeZeroSuccessHold(cycle, now);
  return {
    // Totals must precede the attention report's return cap.
    held: await heldFreshnessCandidates({ root, candidates, budget: cycle.budget, now }),
    applied: candidates.filter(
      (candidate) =>
        (candidate.state === "applied" || candidate.state === "partially_applied") &&
        candidate.acknowledgedAt === null &&
        candidate.approval !== null &&
        now.getTime() - Date.parse(candidate.approval.approvedAt) < APPLIED_NOTICE_MILLISECONDS,
    ),
    zeroSuccessHold: hold === null ? null : { ...hold, attempts: cycle.budget.attempts },
    debt: cycle.debt ?? [],
    // ADR-0604: attention only while the pause lasts; it ends by itself when the pause does.
    usageUnavailable:
      cycle.usageUnavailable?.until === null ||
      cycle.usageUnavailable === undefined ||
      cycle.usageUnavailable === null ||
      Date.parse(cycle.usageUnavailable.until) <= now.getTime()
        ? null
        : { ...cycle.usageUnavailable, until: cycle.usageUnavailable.until },
  };
}

export async function requireFreshnessCandidate(
  root: string,
  candidateId: string,
): Promise<DocumentFreshnessCandidateV1> {
  const candidate = await readFreshnessCandidate(root, candidateId);
  if (candidate === null)
    throw new DocumentFreshnessOperationError(
      "candidate_not_found",
      `Freshness candidate ${candidateId} was not found.`,
    );
  return candidate;
}

/** Acknowledging an applied notice resolves its informational attention item. */
export async function acknowledgeFreshnessCandidate(
  root: string,
  candidate: DocumentFreshnessCandidateV1,
  now: Date,
): Promise<DocumentFreshnessCandidateV1> {
  const next = { ...candidate, acknowledgedAt: now.toISOString() };
  await writeFreshnessCandidate(root, next);
  return next;
}

/**
 * Owner operations (revert and acknowledge) share the knowledge worker's repository lock, so they
 * never race the resident's freshness stage over the same candidate or document.
 */
export async function withDocumentFreshnessOwnerLock<T>(
  root: string,
  run: () => Promise<T>,
): Promise<T> {
  const result = await withRepositoryKnowledgeWorkerLock(
    root,
    "freshness_owner_operation",
    async () =>
      // A materialization journal, live or interrupted, owns repository bytes (ADR-0444, ADR-0465).
      (await materializationTransactionState(root)) === "clear" ? run() : MATERIALIZATION_HELD,
  );
  if (result.status === "processed" && result.result === MATERIALIZATION_HELD)
    throw new DocumentFreshnessOperationError(
      "owner_lock_busy",
      "A knowledge materialization transaction owns the repository; retry after it finishes or recover it.",
    );
  if (result.status === "busy")
    throw new DocumentFreshnessOperationError(
      "owner_lock_busy",
      "The knowledge worker holds the repository lock; retry after its cycle finishes.",
    );
  return result.result as T;
}
