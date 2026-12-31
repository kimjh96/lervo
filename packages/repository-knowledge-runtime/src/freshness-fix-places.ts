// Where the fixes freshness made stand (ADR-1181). A fix is applied in the store view first, and
// reaches the repository only when a commit takes its proposal, so `applied` alone does not say
// that a document is right.
import {
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { sha256, type DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";

import { inspectDocumentProposals } from "./knowledge-proposal-lifecycle.js";
import {
  DOCUMENT_PROPOSAL_EVENT,
  documentProposalEventId,
} from "./knowledge-store-document-proposal.js";

const EVENT_PAGE = 256;
/** The code of a store or a repository that did not read, when its failure carried none. */
const UNNAMED_FAILURE = "knowledge_proposals_unreadable";

/** Every fix in the view is counted in exactly one of the places after `inView`. */
export interface FreshnessFixCounts {
  inView: number;
  onBaseBranch: number;
  /** In a proposal for the bytes the base branch holds, for an agent to commit. */
  waiting: number;
  /** In a proposal for older bytes, which Lervo ends or carries on. */
  overtaken: number;
  declined: number;
  /** Ended without reaching the base branch, with its reason in the store. */
  ended: number;
  /** No proposal and no end is recorded, as before event schema 35. */
  unknown: number;
}

export type FreshnessFixPlaces =
  ({ status: "read" } & FreshnessFixCounts) | { status: "unread"; inView: number; code: string };

type Place = Exclude<keyof FreshnessFixCounts, "inView">;
/** What an event records of one proposal, as far as a fix's place needs it. */
interface ProposalStep {
  at: number;
  proposalId: string;
  state: string;
  reasonCode?: string;
  nextProposalId?: string;
}

/** Where an event says its proposal's document came to rest; null when it says nothing of it. */
function endOf({ state, reasonCode }: ProposalStep): Place | null {
  if (state === "applied") return "onBaseBranch";
  if (state === "declined") return "declined";
  if (state !== "ended") return null;
  return reasonCode === "already_held" ? "onBaseBranch" : "ended";
}

/**
 * What was recorded of each document's proposals since `since`, oldest first. An applied fix leaves
 * the view's state 30 days after its last change (`pruneFreshnessState`), so this never reads
 * further back.
 */
function proposalHistories(
  storage: Pick<KnowledgeStoreStorage, "events">,
  since: number,
): Map<string, ProposalStep[]> {
  const histories = new Map<string, ProposalStep[]>();
  let beforeSeq: number | undefined;
  for (;;) {
    const page = storage.events.listNewestFirst!({
      types: [DOCUMENT_PROPOSAL_EVENT],
      limit: EVENT_PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    const within = page.filter(({ occurredAt }) => Date.parse(occurredAt) >= since);
    for (const { occurredAt, payload } of within) {
      const { documentPathDigest, ...step } = payload as Omit<ProposalStep, "at"> & {
        documentPathDigest: string;
      };
      const known = histories.get(documentPathDigest);
      const recorded = { ...step, at: Date.parse(occurredAt) };
      if (known === undefined) histories.set(documentPathDigest, [recorded]);
      else known.push(recorded);
    }
    if (page.length < EVENT_PAGE || within.length < page.length) break;
    beforeSeq = page.at(-1)!.seq;
  }
  for (const steps of histories.values()) steps.reverse();
  return histories;
}

/**
 * Where the fix made at `at` came to rest, or the proposal that still carries it; null when none was
 * stored for it. A document can have an older proposal beside the fix's own, and that one's end says
 * nothing of the fix (Nari, pli_980dea13), so this follows one proposal: the first stored since the
 * fix, and each that a carried end names.
 */
function followFix(
  steps: readonly ProposalStep[],
  at: number,
): { place: Place } | { proposalId: string } | null {
  let proposalId: string | null = null;
  for (const step of steps) {
    if (proposalId === null) {
      if (step.state === "stored" && step.at >= at) proposalId = step.proposalId;
      continue;
    }
    if (step.proposalId !== proposalId) continue;
    if (step.state === "ended" && step.nextProposalId !== undefined) {
      proposalId = step.nextProposalId;
      continue;
    }
    const place = endOf(step);
    if (place !== null) return { place };
  }
  return proposalId === null ? null : { proposalId };
}

/** The fixes the view holds as applied, with when each was. */
export function appliedFreshnessFixes(
  candidates: readonly DocumentFreshnessCandidateV1[],
): { documentPath: string; at: number }[] {
  return candidates
    .filter(
      ({ state, approval }) =>
        approval !== null && (state === "applied" || state === "partially_applied"),
    )
    .map(({ documentPath, approval }) => ({
      documentPath,
      at: Date.parse(approval!.approvedAt),
    }));
}

/** The place of each fix: the end of its proposal, else the proposal the store still holds. */
export async function readFreshnessFixPlaces(
  storage: KnowledgeStoreStorage,
  checkoutRoot: string,
  fixes: readonly { documentPath: string; at: number }[],
): Promise<FreshnessFixCounts> {
  const counts: FreshnessFixCounts = {
    inView: fixes.length,
    onBaseBranch: 0,
    waiting: 0,
    overtaken: 0,
    declined: 0,
    ended: 0,
    unknown: 0,
  };
  if (fixes.length === 0) return counts;
  const { proposals } = await inspectDocumentProposals(storage, checkoutRoot);
  const held = new Map(
    proposals.map(({ itemId, pending }) => [documentProposalEventId(itemId), pending]),
  );
  const histories = proposalHistories(storage, Math.min(...fixes.map(({ at }) => at)));
  const heldPlace = (proposalId: string): Place => {
    const pending = held.get(proposalId);
    return pending === undefined ? "unknown" : pending ? "waiting" : "overtaken";
  };
  for (const { documentPath, at } of fixes) {
    const followed = followFix(histories.get(sha256(documentPath)) ?? [], at);
    const place =
      followed === null
        ? "unknown"
        : "place" in followed
          ? followed.place
          : heldPlace(followed.proposalId);
    counts[place] += 1;
  }
  return counts;
}

/** {@link readFreshnessFixPlaces} for a status, which says a store it could not read. */
export async function freshnessFixPlaces(
  checkoutRoot: string,
  candidates: readonly DocumentFreshnessCandidateV1[],
): Promise<FreshnessFixPlaces> {
  const fixes = appliedFreshnessFixes(candidates);
  try {
    const storage = await openReadOnlyKnowledgeStoreStorage(checkoutRoot);
    try {
      return { status: "read", ...(await readFreshnessFixPlaces(storage, checkoutRoot, fixes)) };
    } finally {
      await storage.close();
    }
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return {
      status: "unread",
      inView: fixes.length,
      code: typeof code === "string" ? code : UNNAMED_FAILURE,
    };
  }
}
