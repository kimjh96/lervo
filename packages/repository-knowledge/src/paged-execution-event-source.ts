import { executionEvidenceFailure } from "./execution-event-evidence.js";
import { executionPagesBounds, executionPageStarts } from "./execution-event-pages.js";
import { newestRunStart } from "./newest-run.js";
import type { RepositoryKnowledgePolicy, RepositorySupplementalSource } from "./types.js";
import {
  collectVerifiedExecutionWindow,
  type ExecutionEvidenceEvents,
} from "./verified-execution-window.js";

/** The pages of the window, oldest first. */
function newestPages(window: readonly RepositorySupplementalSource[]) {
  const sizeOf = (index: number) => Buffer.byteLength(window[index]!.content);
  const starts = executionPageStarts({ oldest: 0, newest: window.length - 1 }, (end, bounds) =>
    newestRunStart(sizeOf, { oldest: 0, end }, bounds),
  );
  return starts
    .map((start, index) => window.slice(start, index === 0 ? undefined : starts[index - 1]))
    .reverse();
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
  const bounds = executionPagesBounds(input.limits);
  try {
    return newestPages(
      collectVerifiedExecutionWindow({
        events: input.events,
        ...bounds,
        ...(input.anchorRoot === undefined ? {} : { anchorRoot: input.anchorRoot }),
        ...(input.now === undefined ? {} : { now: input.now }),
      }),
    );
  } catch {
    return executionEvidenceFailure();
  }
}
