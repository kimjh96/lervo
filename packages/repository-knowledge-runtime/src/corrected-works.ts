import type { ProjectStorage } from "@lervo/project-storage";
import type { WorkChange, WorkCorrection } from "@lervo/repository-knowledge";

const PAGE = 500;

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

/**
 * Every work up to `until` from the work records' changes: who did it, when its first committed
 * result came, its result commits, and when it was corrected. A change from an older copy never
 * applied (`foldWorkLedger`), so it is skipped here too.
 */
export function readWorks(storage: Events, until: string): Map<string, WorkSeen> {
  const works = new Map<string, WorkSeen>();
  const reviews = new Map<string, string[]>();
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: ["plan.work.changed"] });
    for (const { payload } of page) {
      const change = payload as unknown as DatedChange;
      if (change.occurredAt >= until) continue;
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
      if (record.revision !== seen.revision + 1) continue;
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
    if (page.length < PAGE) break;
    afterSeq = page.at(-1)!.seq;
  }
  for (const [itemId, reviewIds] of reviews) {
    const work = works.get(itemId);
    if (work !== undefined) work.reviewIds = reviewIds;
  }
  return works;
}

/**
 * Every time a work, not a review, was sent back before `until` by someone other than its worker,
 * oldest first: what a worker sends back to itself names no mistake another found.
 */
export function readWorkCorrections(storage: Events, until: string): WorkCorrection[] {
  return [...readWorks(storage, until)]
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
