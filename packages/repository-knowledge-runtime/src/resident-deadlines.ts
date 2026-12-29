import { ResidentDeadlineTimer } from "./resident-deadline-timer.js";

/**
 * ADR-0602: what the resident's one timer waits for. Continuity (ADR-0470) is offered a turn at
 * its own next reconciliation as well as before each cycle, so a cycle waiting for host-wide
 * admission cannot starve it; the
 * health projection refreshes at its age bound; the reconcile deadline is the next due time or a
 * failure retry; ADR-0660's retention deadline runs a retention-only slice; ADR-0962's CI deadline
 * reads the day's workflow runs; ADR-0973's checks agents' memory against the owner rules;
 * ADR-1065's compares decision records; ADR-1071's judges memory whose ground moved. A wall-clock step or a sleep only ever makes a deadline
 * late, never early: the timer fires on the monotonic clock and then hands over only names whose
 * wall-clock moment has passed, re-arming for the rest.
 */
export type ResidentDeadline =
  | "reconcile"
  | "projection"
  | "continuity"
  | "retention"
  | "ci_runs"
  | "memory_canon"
  | "decision_comparison"
  | "memory_ground";

export function residentDeadlines(
  handlers: Record<ResidentDeadline, () => void>,
  onRefused: (name: ResidentDeadline) => void,
): ResidentDeadlineTimer<ResidentDeadline> {
  const order: ResidentDeadline[] = [
    "reconcile",
    "continuity",
    "projection",
    "retention",
    "ci_runs",
    "memory_canon",
    "decision_comparison",
    "memory_ground",
  ];
  return new ResidentDeadlineTimer<ResidentDeadline>(
    (due) => {
      for (const name of order) if (due.includes(name)) handlers[name]();
    },
    Date.now,
    onRefused,
  );
}
