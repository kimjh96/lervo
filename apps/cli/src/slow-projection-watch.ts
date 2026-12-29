// Says which refresh holds the residents' projection process (ADR-1110). Nothing ends a slow refresh,
// so without this a refresh that never ends would leave every repository's health old in silence.

/** How long a refresh may be asked for before the log says so: half of the age health expires at. */
export const SLOW_PROJECTION_MILLISECONDS = 10 * 60_000;

/** The refresh the process works on, and what waits behind it. */
export interface SlowProjection {
  root: string;
  /** Since this refresh was the first in the line. */
  heldMilliseconds: number;
  waiting: number;
  /** Since this refresh, the longest waited for, was asked for. */
  askedMilliseconds: number;
}

export interface SlowProjectionWatch {
  asked(id: number, root: string): void;
  answered(id: number): void;
  /** The process is gone, and every refresh asked of it with it. */
  cleared(): void;
}

/**
 * Follows the line of refreshes, which the process answers in the order they were asked for. It
 * reports the one at its head once that one was asked for this long ago, again each time that wait
 * has doubled, and never two within the same limit, so a line that moves slowly is not one report
 * for each repository.
 */
export function slowProjectionWatch(
  report: (slow: SlowProjection) => void,
  now: () => number = () => performance.now(),
): SlowProjectionWatch {
  let line: { id: number; root: string; askedAt: number }[] = [];
  let headSince = 0;
  let reportAfter = SLOW_PROJECTION_MILLISECONDS;
  let reportedAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const arm = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const head = line[0];
    if (head === undefined) return;
    const at = Math.max(head.askedAt + reportAfter, reportedAt + SLOW_PROJECTION_MILLISECONDS);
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
    reportAfter = SLOW_PROJECTION_MILLISECONDS;
    arm();
  };
  return {
    asked: (id, root) => {
      line.push({ id, root, askedAt: now() });
      if (line.length === 1) headed();
    },
    answered: (id) => {
      const head = line[0]?.id;
      line = line.filter((refresh) => refresh.id !== id);
      if (line[0]?.id !== head) headed();
    },
    cleared: () => {
      line = [];
      arm();
    },
  };
}
