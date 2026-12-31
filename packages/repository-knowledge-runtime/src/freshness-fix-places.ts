// Where the fixes freshness made stand (ADR-1181). A fix is applied in the store view first, and
// reaches the repository only when a commit takes its proposal, so `applied` alone does not say
// that a document is right.
import {
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { sha256, type DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";

import { inspectDocumentProposals } from "./knowledge-proposal-lifecycle.js";
import { DOCUMENT_PROPOSAL_EVENT } from "./knowledge-store-document-proposal.js";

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
interface End {
  at: number;
  place: Place;
}

/** Where an event says its proposal's document came to rest; null when it says nothing of it. */
function endOf(payload: { state?: string; reasonCode?: string }): Place | null {
  if (payload.state === "applied") return "onBaseBranch";
  if (payload.state === "declined") return "declined";
  if (payload.state !== "ended" || payload.reasonCode === "carried") return null;
  return payload.reasonCode === "already_held" ? "onBaseBranch" : "ended";
}

/**
 * The ends recorded since `oldest`, by document, newest first. An applied fix leaves the view's
 * state 30 days after its last change (`pruneFreshnessState`), so this never reads further back.
 */
function endsSince(storage: Pick<KnowledgeStoreStorage, "events">, oldest: number) {
  const ends = new Map<string, End[]>();
  let beforeSeq: number | undefined;
  for (;;) {
    const page = storage.events.listNewestFirst!({
      types: [DOCUMENT_PROPOSAL_EVENT],
      limit: EVENT_PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    for (const event of page) {
      const at = Date.parse(event.occurredAt);
      if (at < oldest) return ends;
      const payload = event.payload as Parameters<typeof endOf>[0] & { documentPathDigest: string };
      const place = endOf(payload);
      if (place === null) continue;
      const known = ends.get(payload.documentPathDigest) ?? [];
      ends.set(payload.documentPathDigest, [...known, { at, place }]);
    }
    if (page.length < EVENT_PAGE) return ends;
    beforeSeq = page.at(-1)!.seq;
  }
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

/**
 * The place of each fix: the first end its document's proposal had after the fix, else the
 * proposal the store still holds since then, else unknown.
 */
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
  const ends = endsSince(storage, Math.min(...fixes.map(({ at }) => at)));
  for (const { documentPath, at } of fixes) {
    const end = ends.get(sha256(documentPath))?.findLast((item) => item.at >= at);
    const held = proposals.filter(
      ({ path, storedAt }) => path === documentPath && Date.parse(storedAt) >= at,
    );
    const place: Place =
      end?.place ??
      (held.some(({ pending }) => pending) ? "waiting" : held.length > 0 ? "overtaken" : "unknown");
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
