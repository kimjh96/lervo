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
import { dayScanFailure, ownerRuleDayScanStart } from "./owner-rule-day-scan-start.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgment-entry.js";

const DAY_MS = 24 * 60 * 60 * 1000;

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
    // The margin of a second pair window covers the scan's own time.
    const before = Date.parse(actionCheckWindow(input.day).from) - ACTION_CHECK_PAIR_WINDOW_MS;
    const afterSeq = await ownerRuleDayScanStart(input.day, before, async (day) => {
      const report = await input.earlierReport(day);
      const checks = report?.actionChecks;
      if (checks?.status !== "read") return null;
      return { readAt: report!.readAt, throughSeq: checks.throughSeq };
    });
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
    return { status: "unreadable", reason: dayScanFailure(error) };
  }
}
