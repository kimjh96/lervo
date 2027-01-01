import type { RunBounds } from "./newest-run.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

const MAXIMUM_PAGES = 4;

const PAGE_BOUNDS: RunBounds = { maximumEvents: 32_768, maximumBytes: 16 * 1024 * 1024 };

/** The bounds of the window the pages are cut from: four pages, within the policy's ceilings. */
export function executionPagesBounds(
  limits: Pick<RepositoryKnowledgePolicy["limits"], "maxFiles" | "maxTotalBytes">,
): RunBounds {
  for (const value of [limits.maxFiles, limits.maxTotalBytes])
    if (!Number.isSafeInteger(value) || value < 1)
      throw new TypeError("The execution evidence aggregate limit is invalid.");
  return {
    maximumEvents: Math.min(MAXIMUM_PAGES * PAGE_BOUNDS.maximumEvents, limits.maxFiles),
    maximumBytes: Math.min(MAXIMUM_PAGES * PAGE_BOUNDS.maximumBytes, limits.maxTotalBytes),
  };
}

/**
 * Where each of at most four pages starts, newest page first, over the members from `oldest` to
 * `newest`. Each page is filled greedily from the newest member not yet on a page, which retains
 * the longest suffix that fits, so the oldest members that would need a fifth page are left out.
 * `runStart` answers for members in memory or in the carried window's index alike.
 */
export function executionPageStarts(
  span: { oldest: number; newest: number },
  runStart: (end: number, bounds: RunBounds) => number,
): number[] {
  const starts: number[] = [];
  let end = span.newest;
  while (starts.length < MAXIMUM_PAGES && end >= span.oldest) {
    const start = Math.max(span.oldest, runStart(end, PAGE_BOUNDS));
    // An event is at most 256 KiB, so the newest one always fits its page.
    if (start > end) break;
    starts.push(start);
    end = start - 1;
  }
  return starts;
}
