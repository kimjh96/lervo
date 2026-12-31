// Says which request a process beside the resident has left without an answer for long (ADR-1110,
// ADR-1147). Nothing ends such a process, so without this one that stands still would leave every
// repository's health old, or its lessons unjudged, in silence.

/**
 * How long a request may wait for its answer before the log says so: half of the age health expires
 * at. A judgment's pass starts no call after 5 minutes, and its last answer and rest take 4 at most.
 */
export const SLOW_REQUEST_MILLISECONDS = 10 * 60_000;

/** The request asked for longest ago, and what else waits. */
export interface SlowRequest {
  root: string;
  /** Since this request was the first in the line. */
  heldMilliseconds: number;
  waiting: number;
  /** Since this request, the longest waited for, was asked for. */
  askedMilliseconds: number;
}

export interface SlowRequestWatch {
  asked(id: number, root: string): void;
  answered(id: number): void;
  /** The process is gone, and every request asked of it with it. */
  cleared(): void;
}

/**
 * Follows the line of requests in the order they were asked for, which need not be the order they are
 * answered in. It reports the one at its head once that one was asked for this long ago, again each
 * time that wait has doubled, and never two within the same limit, so a line that moves slowly is
 * not one report for each repository.
 */
export function slowRequestWatch(
  report: (slow: SlowRequest) => void,
  now: () => number = () => performance.now(),
): SlowRequestWatch {
  let line: { id: number; root: string; askedAt: number }[] = [];
  let headSince = 0;
  let reportAfter = SLOW_REQUEST_MILLISECONDS;
  let reportedAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const arm = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const head = line[0];
    if (head === undefined) return;
    const at = Math.max(head.askedAt + reportAfter, reportedAt + SLOW_REQUEST_MILLISECONDS);
    timer = setTimeout(() => tell(head), Math.max(0, at - now()));
    timer.unref();
  };
  const tell = (head: (typeof line)[number]) => {
    reportedAt = now();
    const askedMilliseconds = reportedAt - head.askedAt;
    reportAfter = 2 * Math.max(reportAfter, askedMilliseconds);
    report({
      root: head.root,
      heldMilliseconds: reportedAt - headSince,
      waiting: line.length - 1,
      askedMilliseconds,
    });
    arm();
  };
  const headed = () => {
    headSince = now();
    reportAfter = SLOW_REQUEST_MILLISECONDS;
    arm();
  };
  return {
    asked: (id, root) => {
      line.push({ id, root, askedAt: now() });
      if (line.length === 1) headed();
    },
    answered: (id) => {
      const head = line[0]?.id;
      line = line.filter((request) => request.id !== id);
      if (line[0]?.id !== head) headed();
    },
    cleared: () => {
      line = [];
      arm();
    },
  };
}
