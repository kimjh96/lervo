import type { ProjectStorage } from "@lervo/project-storage";
import type { WorkChange, WorkCorrection } from "@lervo/repository-knowledge";

const PAGE = 500;
const TYPES = ["plan.work.changed"];
/**
 * How far a change's own time may lie before that of a change written earlier. Of 38,242 changes
 * on 2026-12-28, the furthest lay 52 seconds before.
 */
const OUT_OF_ORDER_MS = 10 * 60 * 1000;

type Events = Pick<ProjectStorage, "events">;
type DatedChange = WorkChange & { readonly occurredAt: string };

/** One work as its record's changes up to a time show it. */
export interface WorkSeen {
  agentId: string;
  title: string;
  review: boolean;
  revision: number;
  resultAt: string | null;
  commits: Set<string>;
  /** When it got a `problem` verdict or was sent back, oldest first. */
  corrections: { revision: number; at: string; by: WorkChange["by"] }[];
  /** The records that review this one. */
  reviewIds: string[];
}

/** Every work change up to `until`, oldest first. */
function* changesUntil(storage: Events, until: string): Generator<DatedChange> {
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: TYPES });
    for (const { payload } of page) {
      const change = payload as unknown as DatedChange;
      if (change.occurredAt < until) yield change;
    }
    if (page.length < PAGE) return;
    afterSeq = page.at(-1)!.seq;
  }
}

/** The work changes in `[since, until)`, oldest first, read from the newest back to `since` only. */
function changesBetween({ events }: Events, since: string, until: string): DatedChange[] {
  if (events.listNewestFirst === undefined)
    throw new TypeError("Corrections need a store that reads its newest events first.");
  const oldest = new Date(Date.parse(since) - OUT_OF_ORDER_MS).toISOString();
  const found: DatedChange[] = [];
  for (let beforeSeq: number | undefined; ;) {
    const page = events.listNewestFirst({
      limit: PAGE,
      types: TYPES,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    const changes = page.map(({ payload }) => payload as unknown as DatedChange);
    found.push(...changes.filter(({ occurredAt }) => occurredAt >= since && occurredAt < until));
    if (page.length < PAGE || changes.at(-1)!.occurredAt < oldest) return found.reverse();
    beforeSeq = page.at(-1)!.seq;
  }
}

/**
 * What the changes show of each work: who did it, when its first committed result came, its result
 * commits, and when it was corrected. A work starts at the first of its changes given here. A later
 * one from an older copy never applied (`foldWorkLedger`), so it is skipped here too.
 */
function worksOf(changes: Iterable<DatedChange>): Map<string, WorkSeen> {
  const works = new Map<string, WorkSeen>();
  const reviews = new Map<string, string[]>();
  for (const change of changes) {
    const { record } = change;
    const seen = works.get(record.itemId) ?? {
      agentId: record.worker.agentId,
      title: record.title,
      review: record.reviews !== null,
      revision: 0,
      resultAt: null,
      commits: new Set<string>(),
      corrections: [],
      reviewIds: [],
    };
    if (seen.revision !== 0 && record.revision !== seen.revision + 1) continue;
    if (seen.revision === 0 && record.reviews !== null)
      reviews.set(record.reviews, [...(reviews.get(record.reviews) ?? []), record.itemId]);
    seen.revision = record.revision;
    seen.agentId = record.worker.agentId;
    seen.title = record.title;
    // Only a review is given a verdict, also one that names no reviewed record (`--reviews`).
    seen.review ||= record.verdicts.length > 0;
    const commit = record.result?.commit ?? null;
    if (commit !== null) {
      seen.resultAt ??= change.occurredAt;
      seen.commits.add(commit);
    }
    if (change.cause === "problem" || change.cause === "returned")
      seen.corrections.push({
        revision: record.revision,
        at: change.occurredAt,
        by: change.by,
      });
    works.set(record.itemId, seen);
  }
  for (const [itemId, reviewIds] of reviews) {
    const work = works.get(itemId);
    if (work !== undefined) work.reviewIds = reviewIds;
  }
  return works;
}

/** Every work up to `until`, from its first change on. */
export const readWorks = (storage: Events, until: string): Map<string, WorkSeen> =>
  worksOf(changesUntil(storage, until));

/**
 * Every time a work, not a review, was sent back in `[since, until)` by someone other than its
 * worker, oldest first: what a worker sends back to itself names no mistake another found.
 */
export function readWorkCorrections(
  storage: Events,
  { since, until }: { readonly since: string; readonly until: string },
): WorkCorrection[] {
  return [...worksOf(changesBetween(storage, since, until))]
    .filter(([, work]) => !work.review)
    .flatMap(([itemId, { title, agentId, reviewIds, corrections }]) =>
      corrections.map(({ revision, at, by }) => ({
        itemId,
        revision,
        title,
        agentId,
        byAgentId: by.kind === "agent" ? by.agentId : null,
        at,
        reviewIds,
      })),
    )
    .filter((correction) => correction.byAgentId !== correction.agentId)
    .sort((one, other) => (one.at < other.at ? -1 : one.at > other.at ? 1 : 0));
}
