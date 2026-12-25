import {
  documentFreshnessEntryDecides,
  type DocumentFreshnessSuspicionSetV1,
  type DocumentFreshnessSuspectDocument,
} from "./document-freshness-suspicion-queue.js";

/** Bounded retention (ADR-0940): at most this many sets, and answered sets only for this long. */
const MAXIMUM_SUSPICION_SETS = 512;
const ANSWERED_RETENTION_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;

/** A set with the entries no newer set answers: what the store would lose or reopen without it. */
interface WeighedSet {
  set: DocumentFreshnessSuspicionSetV1;
  live: DocumentFreshnessSuspectDocument[];
}

export interface RetainedDocumentFreshnessSuspicionSets {
  /** Newest first. */
  kept: DocumentFreshnessSuspicionSetV1[];
  /** Sets dropped for capacity; expired sets are not counted. */
  dropped: number;
  /** Suspicions still open that went with them. */
  droppedOpenSuspicions: number;
}

function open(document: DocumentFreshnessSuspectDocument): boolean {
  const settlement = document.settlement?.settlement;
  return settlement === undefined || settlement === "unresolved" || settlement === "queued";
}

/**
 * An entry is covered when neither reader of the queue looks at it any more: a newer set names its
 * document, and a newer one decides it if this entry could. Sets of one time cover nothing of each
 * other, as two checkouts of one turn do not.
 */
function weigh(newestFirst: readonly DocumentFreshnessSuspicionSetV1[]): WeighedSet[] {
  const named = new Map<string, string>();
  const decided = new Map<string, string>();
  return newestFirst.map((set) => {
    const newer = (times: Map<string, string>, path: string) =>
      (times.get(path) ?? "") > set.occurredAt;
    const live = set.documents.filter(
      (document) =>
        !newer(
          documentFreshnessEntryDecides(set, document) ? decided : named,
          document.documentPath,
        ),
    );
    for (const document of set.documents) {
      if (!named.has(document.documentPath)) named.set(document.documentPath, set.occurredAt);
      if (documentFreshnessEntryDecides(set, document) && !decided.has(document.documentPath))
        decided.set(document.documentPath, set.occurredAt);
    }
    return { set, live };
  });
}

/**
 * Drops at most `maximum` of the sets `mayDrop` allows, oldest first, and only those whose loss
 * changes no answer: none of their live entries is open, and none answers an open entry of an
 * older set that stays.
 */
function withoutAnswered(
  oldestFirst: readonly WeighedSet[],
  maximum: number,
  mayDrop: (item: WeighedSet) => boolean,
): WeighedSet[] {
  /** When the oldest set that stays and holds the document open was recorded. */
  const openSince = new Map<string, string>();
  let dropped = 0;
  return oldestFirst.filter((item) => {
    const answered = item.live.every(
      (document) =>
        !open(document) &&
        (openSince.get(document.documentPath) ?? item.set.occurredAt) >= item.set.occurredAt,
    );
    if (dropped < maximum && answered && mayDrop(item)) {
      dropped += 1;
      return false;
    }
    for (const document of item.set.documents)
      if (open(document) && !openSince.has(document.documentPath))
        openSince.set(document.documentPath, item.set.occurredAt);
    return true;
  });
}

/** A set without documents covers nothing, but its commits were checked, so its age decides. */
const covered = (item: WeighedSet) => item.set.documents.length > 0 && item.live.length === 0;

/**
 * Expires answered sets after their retention and keeps the store within its bound. Past the
 * bound, sets newer ones cover go first, then other answered sets, each oldest first. A set that
 * settled a suspicion stays while an older set still holds it open, so no drop reopens it. Only
 * when no answered set is left does the oldest open one go, and its open suspicions are counted.
 */
export function retainDocumentFreshnessSuspicionSets(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  now: Date,
): RetainedDocumentFreshnessSuspicionSets {
  const newestFirst = [...sets].sort((left, right) =>
    left.occurredAt === right.occurredAt ? 0 : left.occurredAt < right.occurredAt ? 1 : -1,
  );
  const live = withoutAnswered(
    weigh(newestFirst).reverse(),
    Number.POSITIVE_INFINITY,
    ({ set }) => now.getTime() - Date.parse(set.occurredAt) > ANSWERED_RETENTION_MILLISECONDS,
  );
  const excess = (items: readonly WeighedSet[]) => items.length - MAXIMUM_SUSPICION_SETS;
  let kept = withoutAnswered(live, excess(live), covered);
  let droppedOpenSuspicions = 0;
  for (;;) {
    kept = withoutAnswered(kept, excess(kept), () => true);
    if (excess(kept) <= 0) break;
    // The oldest set answers nothing older, so dropping it loses only its own open suspicions.
    droppedOpenSuspicions += kept[0]!.live.filter(open).length;
    kept = kept.slice(1);
  }
  return {
    kept: kept.map(({ set }) => set).reverse(),
    dropped: live.length - kept.length,
    droppedOpenSuspicions,
  };
}
