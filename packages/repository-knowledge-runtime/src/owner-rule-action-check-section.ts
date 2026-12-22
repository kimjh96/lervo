// ADR-0855 section 6: the day report's action checks per agent. It decides where the store scan
// starts from the reports written earlier, reads the day and the pair window around it through the
// scan port, and names each session's agent from the day's turn judgments. A store that cannot be
// read is reported as unreadable with its code, never as a day with no actions.
import {
  ACTION_CHECK_PAIR_WINDOW_MS,
  ownerRuleActionChecks,
  type OwnerRuleActionCheckRow,
} from "./owner-rule-action-checks.js";
import type { ActionCheckScan } from "./owner-rule-action-check-reads.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgment-entry.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many earlier days' reports may name where the scan starts; past them it reads the store from its start. */
export const ACTION_CHECK_SCAN_START_DAYS = 7;

/** The day's action checks as a report states them. */
export type OwnerRuleActionCheckSection =
  | {
      status: "read";
      /** The scan read every record after this sequence number; 0 when no earlier report named one. */
      afterSeq: number;
      /** The newest record the scan saw, or null when the store held none after `afterSeq`. */
      throughSeq: number | null;
      agents: OwnerRuleActionCheckRow[];
    }
  | { status: "unreadable"; reason: string };

/** What the section reads of an earlier report: when it was read and how far its scan went. */
export interface EarlierActionCheckReport {
  readAt: string;
  actionChecks?: OwnerRuleActionCheckSection;
}

/** The time window a day's scan reads: the day and the pair window on both sides of it. */
export function actionCheckWindow(day: string): { from: string; to: string } {
  const from = Date.parse(`${day}T00:00:00.000Z`);
  return {
    from: new Date(from - ACTION_CHECK_PAIR_WINDOW_MS).toISOString(),
    to: new Date(from + DAY_MS + ACTION_CHECK_PAIR_WINDOW_MS).toISOString(),
  };
}

/**
 * Where the scan of `day` may start: after the newest record an earlier report's scan saw, when
 * that scan read before the window began. Every record of the window was appended at or after its
 * own time, so after that record. The margin of a second pair window covers the scan's own time.
 */
async function scanStart(
  day: string,
  earlierReport: (day: string) => Promise<EarlierActionCheckReport | null>,
): Promise<number> {
  const before = Date.parse(actionCheckWindow(day).from) - ACTION_CHECK_PAIR_WINDOW_MS;
  const start = Date.parse(`${day}T00:00:00.000Z`);
  let afterSeq = 0;
  for (let back = 1; back <= ACTION_CHECK_SCAN_START_DAYS; back += 1) {
    const earlier = new Date(start - back * DAY_MS).toISOString().slice(0, 10);
    const report = await earlierReport(earlier).catch(() => null);
    const checks = report?.actionChecks;
    if (checks?.status !== "read" || checks.throughSeq === null) continue;
    if (Date.parse(report!.readAt) < before) afterSeq = Math.max(afterSeq, checks.throughSeq);
  }
  return afterSeq;
}

/** The failure's code, or its name: never its message, which may carry a path. */
function failureReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code !== "") return code;
  return error instanceof Error ? error.name : "unknown";
}

/** The day's action checks per agent, or why the store could not be read. */
export async function ownerRuleActionCheckSection(input: {
  day: string;
  /** The turn judgments that name each session's agent. */
  entries: readonly TurnJudgmentEntry[];
  earlierReport: (day: string) => Promise<EarlierActionCheckReport | null>;
  scan: (window: { from: string; to: string; afterSeq: number }) => Promise<ActionCheckScan>;
}): Promise<OwnerRuleActionCheckSection> {
  const agents = new Map<string, string>();
  for (const entry of input.entries)
    if (entry.agentId !== null) agents.set(entry.sessionDigest, entry.agentId);
  try {
    const afterSeq = await scanStart(input.day, input.earlierReport);
    const scan = await input.scan({ ...actionCheckWindow(input.day), afterSeq });
    const from = `${input.day}T00:00:00.000Z`;
    return {
      status: "read",
      afterSeq: scan.afterSeq,
      throughSeq: scan.throughSeq,
      agents: ownerRuleActionChecks({
        records: scan.records,
        from,
        to: new Date(Date.parse(from) + DAY_MS).toISOString(),
        agentOf: (sessionDigest) => agents.get(sessionDigest) ?? null,
      }),
    };
  } catch (error) {
    return { status: "unreadable", reason: failureReason(error) };
  }
}
