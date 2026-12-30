import {
  documentFreshnessEntryAnswered,
  documentFreshnessEntryDecides,
  type DocumentFreshnessSuspicionSetV1,
  type DocumentFreshnessSuspectDocument,
} from "./document-freshness-suspicion-queue.js";
import { canonicalJson } from "./integrity.js";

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

/** What an entry asks about, apart from the line that names it. */
const asked = (document: DocumentFreshnessSuspectDocument) =>
  document.reasons
    .filter((reason) => reason.answeredAt === undefined)
    .map(({ reason, target, via }) => canonicalJson([reason, target, via]));

/** The times newer sets hold for a document: each value is the newest set's. */
interface NewerEntries {
  /** A set names the document. */
  named?: string;
  /** An entry settles it, so the queue reads nothing older. */
  settled?: string;
  /** An open entry that decides it asks this too, by what is asked. */
  asks: Map<string, string>;
}

/**
 * An entry is covered when neither reader of the queue looks at it any more: a newer set names its
 * document, and, if this entry could decide it, a newer one settles it, or this one is open and
 * newer open ones ask all that it asks (ADR-1125). A newer open entry covers no settled one: the
 * queue reads on behind it, up to the entry that settles. Sets of one time cover nothing of each
 * other, as two checkouts of one turn do not.
 */
function weigh(newestFirst: readonly DocumentFreshnessSuspicionSetV1[]): WeighedSet[] {
  const byDocument = new Map<string, NewerEntries>();
  return newestFirst.map((set) => {
    const newer = (time: string | undefined) => (time ?? "") > set.occurredAt;
    const live = set.documents.filter((document) => {
      const entries = byDocument.get(document.documentPath);
      if (entries === undefined) return true;
      if (!documentFreshnessEntryDecides(set, document)) return !newer(entries.named);
      if (newer(entries.settled)) return false;
      return !open(document) || !asked(document).every((item) => newer(entries.asks.get(item)));
    });
    for (const document of set.documents) {
      // It settles nothing else about its document (ADR-1137), so it covers nothing either.
      if (documentFreshnessEntryAnswered(document)) continue;
      const entries: NewerEntries = byDocument.get(document.documentPath) ?? { asks: new Map() };
      byDocument.set(document.documentPath, entries);
      entries.named ??= set.occurredAt;
      if (!documentFreshnessEntryDecides(set, document)) continue;
      if (!open(document)) entries.settled ??= set.occurredAt;
      else
        for (const item of asked(document))
          if (!entries.asks.has(item)) entries.asks.set(item, set.occurredAt);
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
