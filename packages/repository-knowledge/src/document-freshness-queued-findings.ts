import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { documentFreshnessQuestionAnswers } from "./document-freshness-assessment.js";
import type { readDocumentFreshnessAssessments } from "./document-freshness-assessment-store.js";
import type { DocumentFreshnessFindingSuspicionInput } from "./document-freshness-finding.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { documentFreshnessReasonAsks } from "./document-freshness-suspicion.js";
import type { QueuedDocumentFreshnessSuspicion } from "./document-freshness-suspicion-queue.js";
import {
  recordResidentDocumentFreshnessSuspicions,
  type ResidentFreshnessCheck,
} from "./document-freshness-resident-check.js";
import { readDocumentFreshnessSuspicionStore } from "./document-freshness-suspicion-store.js";
import {
  unansweredSuspicions,
  type DocumentFreshnessAnswerReading,
} from "./document-freshness-unanswered.js";
import { readDocumentFreshnessUncheckedStore } from "./document-freshness-unchecked-store.js";
import { sha256 } from "./integrity.js";

/**
 * ADR-0716 section 5: which queued suspicions are still open for the freshness stage, and what
 * each one names. Settlement by update reads Git; everything else is a function of the queue.
 */
const execute = promisify(execFile);
const MAXIMUM_TEXT_BYTES = 1024 * 1024;

type QueuedReason = QueuedDocumentFreshnessSuspicion["document"]["reasons"][number];

const pathTarget = (reason: QueuedReason): string | null =>
  reason.target.startsWith("path:") ? reason.target.slice("path:".length) : null;

/** The path whose change is the reason, or null when the reason is not a change of one path. */
function reasonChangedPath(reason: QueuedReason): string | null {
  // The named path, so a named directory expands to its changes between the two revisions.
  if (reason.reason === "path_changed" || reason.reason === "linked_summary_changed")
    return pathTarget(reason) ?? reason.via;
  if (reason.reason === "path_removed" || reason.reason === "moved_target")
    return pathTarget(reason);
  return reason.reason === "package_removed" ? reason.via : null;
}

const sortedPaths = (paths: ReadonlyArray<string | null>): string[] =>
  [...new Set(paths.filter((path): path is string => path !== null && path !== ""))].sort();

/**
 * ADR-0716: the paths a queued suspicion names, so the evidence carries the diff of the change that
 * raised it and nothing else: the changed path or directory a path reason names, the linked summary
 * document that changed (ADR-1119), the removed or moved target, and a removed package's directory.
 */
export function suspicionChangedPaths(
  queued: QueuedDocumentFreshnessSuspicion | undefined,
): string[] {
  return sortedPaths((queued?.document.reasons ?? []).map(reasonChangedPath));
}

/**
 * ADR-1117: the paths behind the reasons that are no change of one path, such as an amendment or a
 * suspect linked document. No diff is sent for them, but the question is about what they hold.
 */
export function suspicionNamedPaths(
  queued: QueuedDocumentFreshnessSuspicion | undefined,
): string[] {
  return sortedPaths(
    (queued?.document.reasons ?? [])
      .filter(
        (reason) =>
          documentFreshnessReasonAsks(reason.reason) && reasonChangedPath(reason) === null,
      )
      .flatMap((reason) => [pathTarget(reason), reason.via]),
  );
}

/** ADR-0716: what kept the queue complete or could not, as the cycle state and status report it. */
export interface DocumentFreshnessQueueHealth {
  /** This cycle's resident check of commits no turn end checked. */
  resident: ResidentFreshnessCheck;
  /** Sets dropped since the store began; null when unknown, as when it could not be read. */
  droppedSetCount: number | null;
  /** Suspicions still open in them; null when unknown, as when an older store did not say. */
  droppedOpenSuspicionCount: number | null;
  /**
   * Changes a gate or the resident could not check, kept for the turn end or the resident. Null,
   * like the counts below, when the store that keeps them could not be read.
   */
  uncheckedCount: number | null;
  /** When the newest kept unchecked change was missed; null when none is kept or known. */
  lastUncheckedAt: string | null;
  /**
   * How many of them are ranges of the resident. The resident is the last check, so one it did not
   * clear waits for its retry or, when its start is lost, for a check from the covered HEAD.
   */
  residentUncheckedCount: number | null;
  /** Unchecked changes dropped since the store began; none is dropped silently. */
  droppedUncheckedCount: number | null;
  /** How many of the dropped are ranges of the resident; null when an older store did not say. */
  droppedResidentUncheckedCount: number | null;
  /** Additive (ADR-1064); absent in a state an older version wrote. */
  answers?: DocumentFreshnessAnswerReading;
}

/** The queue as the freshness stage reads it, with its health. */
export interface DocumentFreshnessQueueReading {
  queued: Map<string, QueuedDocumentFreshnessSuspicion>;
  health: DocumentFreshnessQueueHealth;
}

/**
 * ADR-0716 section 5: first the resident check records the commits since the last checked
 * revision, then the queued suspicions are read by document; a record never reaches a provider.
 */
export async function queuedLivingSuspicions(input: {
  root: string;
  head: string;
  now: Date;
  recordRoots: readonly string[];
  assembledCommit: string | null;
  /** The checkout whose store the agents' gates write; null when `root` is that checkout. */
  agentCheckout: string | null;
}): Promise<DocumentFreshnessQueueReading> {
  const { root, head, now, recordRoots } = input;
  const agentStore =
    input.agentCheckout === null
      ? null
      : await readDocumentFreshnessSuspicionStore(input.agentCheckout);
  const resident = await recordResidentDocumentFreshnessSuspicions({
    root,
    head,
    now,
    assembledCommit: input.assembledCommit,
  }).catch((): ResidentFreshnessCheck => ({
    status: "unchecked",
    reasonCode: "store_unavailable",
  }));
  const [store, unchecked] = await Promise.all([
    readDocumentFreshnessSuspicionStore(root),
    readDocumentFreshnessUncheckedStore(root),
  ]);
  const unanswered = await unansweredSuspicions({
    ...{ root, head, now },
    own: store.sets,
    agents: agentStore === null ? [] : agentStore.unreadable === null ? agentStore.sets : null,
  });
  const queued = new Map<string, QueuedDocumentFreshnessSuspicion>();
  for (const item of unanswered.queued)
    if (!documentFreshnessRecord(item.document.documentPath, recordRoots))
      queued.set(item.document.documentPath, item);
  const kept = unchecked.unreadable === null ? unchecked.changes : null;
  return {
    queued,
    health: {
      resident,
      droppedSetCount: store.droppedSetCount,
      droppedOpenSuspicionCount: store.droppedOpenSuspicionCount,
      uncheckedCount: kept?.length ?? null,
      lastUncheckedAt:
        kept
          ?.map((change) => change.occurredAt)
          .sort()
          .at(-1) ?? null,
      residentUncheckedCount:
        kept?.filter((change) => change.enforcementPoint === "resident").length ?? null,
      droppedUncheckedCount: unchecked.droppedCount,
      droppedResidentUncheckedCount: unchecked.droppedResidentCount,
      answers: unanswered.answers,
    },
  };
}

/** `sha256` of a document's bytes at a revision, or null when Git cannot read them there. */
async function blobHash(root: string, revision: string, path: string): Promise<string | null> {
  try {
    const { stdout } = await execute(
      "git",
      ["--no-optional-locks", "-C", root, "cat-file", "blob", `${revision}:${path}`],
      { encoding: "buffer", maxBuffer: MAXIMUM_TEXT_BYTES, timeout: 60_000, windowsHide: true },
    );
    return sha256(stdout);
  } catch {
    return null;
  }
}

/**
 * ADR-0716: a queued suspicion is settled when the document was updated after the change that
 * raised it (its bytes differ from those at the change's revision, or from the settled hash), or
 * when a verified no-change assessment of the current bytes answered it (ADR-1117). When neither
 * the revision nor a settled hash gives the earlier bytes, the suspicion stays open.
 */
export async function suspicionSettled(input: {
  root: string;
  suspicion: QueuedDocumentFreshnessSuspicion;
  documentHash: string;
  assessments: Awaited<ReturnType<typeof readDocumentFreshnessAssessments>>;
}): Promise<boolean> {
  const { suspicion, documentHash } = input;
  const path = suspicion.document.documentPath;
  const raisedOn =
    (suspicion.headRevision === null
      ? null
      : await blobHash(input.root, suspicion.headRevision, path)) ??
    suspicion.document.settlement?.documentHash ??
    null;
  if (raisedOn !== null && raisedOn !== documentHash) return true;
  const raised = { raisedAt: suspicion.occurredAt, reasons: suspicion.document.reasons };
  return input.assessments.some(
    ({ assessment }) =>
      assessment.documentPath === path &&
      assessment.documentHash === documentHash &&
      documentFreshnessQuestionAnswers(assessment.dependency.question, raised),
  );
}

export function suspicionInput(
  queued: QueuedDocumentFreshnessSuspicion | undefined,
): DocumentFreshnessFindingSuspicionInput | null {
  if (queued === undefined) return null;
  return {
    baseRevision: queued.baseRevision,
    raisedAt: queued.occurredAt,
    reasons: queued.document.reasons.map((reason) => ({
      reason: reason.reason,
      target: reason.target,
      line: reason.line,
      via: reason.via,
    })),
  };
}
