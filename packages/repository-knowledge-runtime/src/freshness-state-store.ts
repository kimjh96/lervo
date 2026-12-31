import { readdir, rm } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import {
  documentFreshnessCandidateIdPattern,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessDebt,
  type DocumentFreshnessHold,
  type DocumentFreshnessObservation,
  type DocumentFreshnessSummary,
} from "@lervo/repository-knowledge";

import type { FreshnessPageAnswers } from "./freshness-candidate-request.js";
import type { FreshnessEvidenceGap } from "./freshness-evidence-gap.js";
import {
  inspectPrivate,
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivateGoingOn,
  writePrivate,
} from "./instruction-capture-private-file.js";
import type { SetAsideReason } from "./private-record-set-aside.js";

/**
 * Rebuildable freshness state under `.lervo/state/knowledge/` (ADR-0463): candidates sharded by
 * identifier, holds by finding, and one cycle file. Events plus the repository can rebuild every
 * record; nothing here is canonical and nothing is tracked. Rebuilding costs provider calls, and
 * the day's budget and the backoffs are told by these records alone, so one that does not read is
 * kept aside instead of being replaced (pli_da04f0ef).
 */
export const FRESHNESS_CANDIDATE_ROOT = ".lervo/state/knowledge/freshness-candidates";
export const FRESHNESS_HOLD_ROOT = ".lervo/state/knowledge/freshness-holds";
export const FRESHNESS_CYCLE_PATH = ".lervo/state/knowledge/freshness-cycle.json";

const MAXIMUM_CANDIDATES = 512;
const MAXIMUM_HOLDS = 512;
const TERMINAL_RETENTION_MILLISECONDS = 30 * 86_400_000;
const TERMINAL_STATES = new Set<DocumentFreshnessCandidateV1["state"]>([
  "applied",
  "rejected",
  "superseded",
  "reverted",
  "verified",
]);

export interface FreshnessCycleState {
  schemaVersion: 1;
  /** Fence over HEAD, working-tree status, policy, holds, and candidate states. */
  observationKey: string | null;
  findingsDigest: string | null;
  /** First observation time per finding digest, so priority ages survive restarts. */
  firstSeen: Record<string, string>;
  budget: { day: string; tokensUsed: number; attempts: number; verified: number };
  summary: DocumentFreshnessSummary;
  lastCycleAt: string | null;
  evidenceRecovery?: Record<
    string,
    {
      attempts: number;
      receiptHash: string;
      nextCursor: string | null;
      reason: string;
      /** Additive (ADR-1070): what kept the evidence from being whole, and at which paths. */
      gaps?: FreshnessEvidenceGap[];
      /** Additive (ADR-1125): a smaller question of the document is asked in place of this one. */
      narrowed?: true;
    }
  >;
  /** Additive (ADR-0561): findings Lervo holds as its own debt, with their backoff. */
  debt?: DocumentFreshnessDebt[];
  /**
   * Additive (ADR-0716): the last observed cycle's resident check, sets dropped for capacity, and
   * unchecked changes behind the suspicion queue; null when the cycle could not observe it.
   */
  suspicionQueue?: DocumentFreshnessObservation["suspicionQueue"];
  /** Additive (ADR-1066): what the last cycle's check for removed code names could not say. */
  codeNames?: DocumentFreshnessObservation["codeNames"];
  /** Additive (ADR-1152): what history could not say of the absent paths that documents name. */
  pathHistory?: DocumentFreshnessObservation["pathHistory"];
  /**
   * Additive (ADR-0561): five attempts today produced no verified candidate, so new generation
   * pauses until `until`; `level` doubles the backoff while the window stays without success.
   */
  zeroSuccessHold?: { since: string; until: string; level: number } | null;
  /**
   * Additive (ADR-0598): the outcome the last recorded cycle event reported, without its identity
   * and time, so a cycle that repeats it without progress records nothing new.
   */
  lastOutcomeDigest?: string | null;
  /**
   * Additive (ADR-0604): no-change reviews in a row whose provider reported no usage. From the
   * third, that provider's reviews are not paid for until `until`; a review with usage clears it.
   */
  usageUnavailable?: {
    provider: string;
    count: number;
    since: string;
    until: string | null;
  } | null;
  /**
   * Additive (ADR-0791): per finding digest, the no-change answers its pages gave in earlier cycles,
   * kept while the finding is observed and its bundle asks the same (ADR-0972).
   */
  pageAnswers?: Record<string, FreshnessPageAnswers>;
  /** Additive (ADR-1070): when each document last had its turn, so the others go before it. */
  turns?: Record<string, string>;
}

export function emptyFreshnessCycleState(): FreshnessCycleState {
  return {
    schemaVersion: 1,
    observationKey: null,
    findingsDigest: null,
    firstSeen: {},
    budget: { day: "", tokensUsed: 0, attempts: 0, verified: 0 },
    summary: {
      staleCount: 0,
      safetyCount: 0,
      firstSafetyPath: null,
      awaitingReviewCount: 0,
      appliedRecentPaths: [],
      blocked: false,
    },
    lastCycleAt: null,
  };
}

/**
 * A record a reader that only shows it could not read. The stage moves it aside whole when it next
 * runs, which it does not while the repository's policy turns freshness off (pli_eab4a2b1).
 */
class FreshnessStateUnreadableError extends Error {
  readonly code = "freshness_state_unreadable";
  constructor(path: string, reason: SetAsideReason) {
    super(
      `freshness_state_unreadable: ${path} is there and did not read (${reason}). The next freshness cycle that runs here keeps it aside whole and starts again without it, and lervo application attention then names it. While the knowledge policy turns freshness off, none runs and the file can stay as it is.`,
    );
    this.name = "FreshnessStateUnreadableError";
  }
}

/**
 * What reading does with a record that is there and does not read. The stage, which writes the
 * state, moves it aside before anything can replace it; every other reader moves nothing.
 */
type FreshnessReading = "set_aside" | "inspect";

function place(path: string): { directory: string; name: string } {
  return { directory: posix.dirname(path), name: posix.basename(path) };
}

async function readRecord(
  root: string,
  path: string,
  knows: (value: unknown) => boolean,
  reading: FreshnessReading,
): Promise<unknown> {
  const { directory, name } = place(path);
  if (reading === "set_aside")
    return readPrivateGoingOn(root, directory, name, MAXIMUM_PER_ITEM_RECORD_BYTES, knows);
  const seen = await inspectPrivate(root, directory, name, MAXIMUM_PER_ITEM_RECORD_BYTES, knows);
  if (seen.state === "unreadable") throw new FreshnessStateUnreadableError(path, seen.reason);
  return seen.state === "absent" ? null : seen.value;
}

async function writeRecord(root: string, path: string, value: unknown): Promise<void> {
  const { directory, name } = place(path);
  await writePrivate(root, directory, name, value, MAXIMUM_PER_ITEM_RECORD_BYTES);
}

/** The names in one state directory; none when it is absent. */
async function namesIn(root: string, directory: string, named: RegExp): Promise<string[]> {
  const names = await readdir(resolve(root, directory)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names.filter((name) => named.test(name)).sort();
}

function candidatePath(candidateId: string): string {
  const hex = candidateId.slice("kfresh_".length);
  return `${FRESHNESS_CANDIDATE_ROOT}/${hex.slice(0, 2)}/${candidateId}.json`;
}

function validCandidate(value: unknown): value is DocumentFreshnessCandidateV1 {
  const item = value as Partial<DocumentFreshnessCandidateV1> | null;
  return (
    item !== null &&
    typeof item === "object" &&
    item.schemaVersion === 1 &&
    typeof item.candidateId === "string" &&
    documentFreshnessCandidateIdPattern.test(item.candidateId) &&
    typeof item.documentPath === "string" &&
    typeof item.state === "string" &&
    Array.isArray(item.hunks)
  );
}

const isCandidate = (candidateId: string) => (value: unknown) =>
  validCandidate(value) && value.candidateId === candidateId;

/** One candidate for a reader that shows it; null when absent, and it throws when unreadable. */
export async function readFreshnessCandidate(
  root: string,
  candidateId: string,
): Promise<DocumentFreshnessCandidateV1 | null> {
  if (!documentFreshnessCandidateIdPattern.test(candidateId)) return null;
  return (await readRecord(
    root,
    candidatePath(candidateId),
    isCandidate(candidateId),
    "inspect",
  )) as DocumentFreshnessCandidateV1 | null;
}

export async function writeFreshnessCandidate(
  root: string,
  candidate: DocumentFreshnessCandidateV1,
): Promise<void> {
  const path = candidatePath(candidate.candidateId);
  // One that does not read is kept aside first, never written over.
  await readRecord(root, path, isCandidate(candidate.candidateId), "set_aside");
  await writeRecord(root, path, candidate);
}

/** Every candidate, newest update first; `inspect` throws at one that does not read. */
export async function listFreshnessCandidates(
  root: string,
  reading: FreshnessReading = "inspect",
): Promise<DocumentFreshnessCandidateV1[]> {
  const candidates: DocumentFreshnessCandidateV1[] = [];
  for (const shard of await namesIn(root, FRESHNESS_CANDIDATE_ROOT, /^[a-f0-9]{2}$/u)) {
    const directory = `${FRESHNESS_CANDIDATE_ROOT}/${shard}`;
    for (const name of await namesIn(root, directory, /\.json$/u)) {
      const candidateId = name.slice(0, -".json".length);
      if (!documentFreshnessCandidateIdPattern.test(candidateId)) continue;
      const value = await readRecord(
        root,
        `${directory}/${name}`,
        isCandidate(candidateId),
        reading,
      );
      if (value !== null) candidates.push(value as DocumentFreshnessCandidateV1);
    }
  }
  return candidates.sort((left, right) =>
    left.updatedAt === right.updatedAt
      ? inOneOrder(left.candidateId, right.candidateId)
      : inOneOrder(right.updatedAt, left.updatedAt),
  );
}

function holdPath(findingDigest: string): string {
  return `${FRESHNESS_HOLD_ROOT}/${findingDigest.slice("sha256:".length, "sha256:".length + 32)}.json`;
}

function validHold(value: unknown): value is DocumentFreshnessHold {
  const hold = value as Partial<DocumentFreshnessHold> | null;
  return (
    hold?.schemaVersion === 1 &&
    typeof hold.findingDigest === "string" &&
    typeof hold.documentPath === "string" &&
    typeof hold.until === "string" &&
    Number.isFinite(Date.parse(hold.until))
  );
}

export async function writeFreshnessHold(root: string, hold: DocumentFreshnessHold): Promise<void> {
  const path = holdPath(hold.findingDigest);
  // One that does not read is kept aside first, never written over.
  await readRecord(root, path, validHold, "set_aside");
  await writeRecord(root, path, hold);
}

export async function removeFreshnessHold(root: string, findingDigest: string): Promise<void> {
  await rm(resolve(root, holdPath(findingDigest)), { force: true });
}

/** Every hold; `inspect` throws at one that does not read. */
export async function listFreshnessHolds(
  root: string,
  reading: FreshnessReading = "inspect",
): Promise<DocumentFreshnessHold[]> {
  const holds: DocumentFreshnessHold[] = [];
  for (const name of await namesIn(root, FRESHNESS_HOLD_ROOT, /^[a-f0-9]{32}\.json$/u)) {
    const value = await readRecord(root, `${FRESHNESS_HOLD_ROOT}/${name}`, validHold, reading);
    if (value !== null) holds.push(value as DocumentFreshnessHold);
  }
  return holds;
}

function validCycleState(value: unknown): value is Partial<FreshnessCycleState> {
  const state = value as Partial<FreshnessCycleState> | null;
  return state?.schemaVersion === 1 && typeof state.budget === "object" && state.budget !== null;
}

/** The cycle's state; the empty one when there is none, or once one that did not read is aside. */
export async function readFreshnessCycleState(
  root: string,
  reading: FreshnessReading = "inspect",
): Promise<FreshnessCycleState> {
  const value = (await readRecord(
    root,
    FRESHNESS_CYCLE_PATH,
    validCycleState,
    reading,
  )) as Partial<FreshnessCycleState> | null;
  const empty = emptyFreshnessCycleState();
  if (value === null) return empty;
  return {
    ...empty,
    ...value,
    firstSeen: { ...(value.firstSeen ?? {}) },
    summary: { ...empty.summary, ...(value.summary ?? {}) },
  } as FreshnessCycleState;
}

export async function writeFreshnessCycleState(
  root: string,
  state: FreshnessCycleState,
): Promise<void> {
  await writeRecord(root, FRESHNESS_CYCLE_PATH, state);
}

/**
 * Bounded retention: terminal candidates older than 30 days and expired holds are removed, and
 * the store keeps at most 512 candidates and 512 holds, newest first. Open candidates are kept.
 */
export async function pruneFreshnessState(root: string, now: Date): Promise<void> {
  const candidates = await listFreshnessCandidates(root, "set_aside");
  let kept = 0;
  for (const candidate of candidates) {
    const terminal = TERMINAL_STATES.has(candidate.state);
    const expired =
      now.getTime() - Date.parse(candidate.updatedAt) > TERMINAL_RETENTION_MILLISECONDS;
    if (terminal && (expired || kept >= MAXIMUM_CANDIDATES))
      await rm(resolve(root, candidatePath(candidate.candidateId)), { force: true });
    else kept += 1;
  }
  const holds = (await listFreshnessHolds(root, "set_aside")).sort((left, right) =>
    inOneOrder(right.until, left.until),
  );
  for (const [index, hold] of holds.entries())
    if (Date.parse(hold.until) <= now.getTime() || index >= MAXIMUM_HOLDS)
      await rm(resolve(root, holdPath(hold.findingDigest)), { force: true });
}
