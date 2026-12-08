import { executionEvidenceFailure } from "./execution-event-evidence.js";
import type { RepositoryKnowledgePolicy, RepositorySupplementalSource } from "./types.js";
import {
  collectVerifiedExecutionWindow,
  type ExecutionEvidenceEvents,
} from "./verified-execution-window.js";

const maximumPages = 4;
const maximumPageSources = 32_768;
const maximumPageBytes = 16 * 1024 * 1024;

/**
 * Fills at most four pages from the newest source backwards. Greedy filling from one end retains
 * the longest suffix that fits, so the oldest sources that would need a fifth page are left out.
 */
function newestPages(window: readonly RepositorySupplementalSource[]) {
  const pages: RepositorySupplementalSource[][] = [];
  let page: RepositorySupplementalSource[] = [];
  let pageBytes = 0;
  for (let index = window.length - 1; index >= 0; index -= 1) {
    const source = window[index]!;
    const bytes = Buffer.byteLength(source.content);
    if (page.length >= maximumPageSources || pageBytes + bytes > maximumPageBytes) {
      pages.push(page.reverse());
      if (pages.length >= maximumPages) return pages.reverse();
      page = [];
      pageBytes = 0;
    }
    page.push(source);
    pageBytes += bytes;
  }
  if (page.length !== 0) pages.push(page.reverse());
  return pages.reverse();
}

/**
 * Pages become available only after the pinned canonical prefix is verified: the store hash-checks
 * each returned event and the snapshot traversal checks every link to the head, from the first
 * event or from a recorded anchor (ADR-0778).
 *
 * ADR-0554: the pages hold the most recent execution events through that head that fit the four
 * pages and the tracked policy's source-count and aggregate-byte ceilings. A longer history selects
 * this deterministic window instead of failing; older execution events are still validated but
 * not returned, so the pages are partial evidence whenever history outgrows them.
 */
export function collectExecutionEventSourcePages(input: {
  events: ExecutionEvidenceEvents;
  limits: Pick<RepositoryKnowledgePolicy["limits"], "maxFiles" | "maxTotalBytes">;
  /** The checkout whose private state holds the verified anchor (ADR-0778). */
  anchorRoot?: string;
  now?: Date;
}): RepositorySupplementalSource[][] {
  for (const value of [input.limits.maxFiles, input.limits.maxTotalBytes])
    if (!Number.isSafeInteger(value) || value < 1)
      throw new TypeError("The execution evidence aggregate limit is invalid.");

  try {
    return newestPages(
      collectVerifiedExecutionWindow({
        events: input.events,
        maximumEvents: Math.min(maximumPages * maximumPageSources, input.limits.maxFiles),
        maximumBytes: Math.min(maximumPages * maximumPageBytes, input.limits.maxTotalBytes),
        ...(input.anchorRoot === undefined ? {} : { anchorRoot: input.anchorRoot }),
        ...(input.now === undefined ? {} : { now: input.now }),
      }),
    );
  } catch {
    return executionEvidenceFailure();
  }
}
