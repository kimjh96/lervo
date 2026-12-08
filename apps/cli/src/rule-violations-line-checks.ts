// ADR-0744, "A line check at the next tool call", in the audit view: which confirmed violation a
// line check found first, and whether a tool call was denied for it. A check names its turn the way
// the turn judgment does, so a violation and a finding meet on the turn key and the rule.
import type { TurnLineCheck } from "@lervo/repository-knowledge-runtime";

/** A line check's part in one confirmed violation. */
export interface ViolationLineCheck {
  /** When the check that found it recorded its finding. */
  foundAt: string;
  /** When a tool call was denied for it; null while none was. */
  deniedAt: string | null;
}

/** The line checks of the report's window, by how each ended. */
export interface LineCheckCounts {
  judged: number;
  /** Checks whose finding named a violation. */
  found: number;
  denied: number;
  running: number;
  unchecked: Record<string, number>;
}

/** The first finding of `ruleId` in the turn `turnKey`, or null when no line check found it. */
export function violationLineCheck(
  checks: readonly TurnLineCheck[],
  turnKey: string,
  ruleId: string,
): ViolationLineCheck | null {
  const found = checks.find(
    (check) =>
      check.turnKey === turnKey &&
      check.status === "judged" &&
      check.violations.some((violation) => violation.ruleId === ruleId),
  );
  return found === undefined
    ? null
    : { foundAt: found.updatedAt, deniedAt: found.deniedAt ?? null };
}

export function lineCheckCounts(
  checks: readonly TurnLineCheck[],
  since: Date,
  agentId: string | null,
): LineCheckCounts {
  const counts: LineCheckCounts = { judged: 0, found: 0, denied: 0, running: 0, unchecked: {} };
  for (const check of checks) {
    if (Date.parse(check.startedAt) < since.getTime()) continue;
    if (agentId !== null && check.agentId !== agentId) continue;
    if (check.status === "running") counts.running += 1;
    else if (check.status === "unchecked") {
      const reason = check.reason ?? "unknown";
      counts.unchecked[reason] = (counts.unchecked[reason] ?? 0) + 1;
    } else {
      counts.judged += 1;
      if (check.violations.length > 0) counts.found += 1;
      if (check.deniedAt !== undefined) counts.denied += 1;
    }
  }
  return counts;
}

/** The report's line about the line checks; it never reads an unread record as none. */
export function formatLineCheckCounts(counts: LineCheckCounts | "unreadable"): string {
  if (counts === "unreadable")
    return "The line check record could not be read, so no violation is shown as found at a line check.";
  const unchecked = Object.entries(counts.unchecked)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([reason, count]) => `${count} ${reason}`);
  return `Line checks (ADR-0744): ${counts.judged} judged, ${counts.found} found a break, ${counts.denied} denied a call, ${counts.running} running, ${unchecked.length === 0 ? "0 unchecked" : `unchecked: ${unchecked.join(", ")}`}.`;
}

/** What a violation's line says of its line check. */
export function formatViolationLineCheck(lineCheck: ViolationLineCheck | null): string {
  if (lineCheck === null) return "";
  return lineCheck.deniedAt === null
    ? `; found at a line check ${lineCheck.foundAt}, no call denied yet`
    : `; found at a line check ${lineCheck.foundAt}, call denied ${lineCheck.deniedAt}`;
}
