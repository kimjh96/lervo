// ADR-0875: the day report's judgment cost. It reads the day's recorded calls and the sessions'
// usage records apart, so one that cannot be read is named with its code and leaves the other
// counted.
import { readJudgmentCalls } from "./judgment-call-record.js";
import { judgmentCostByAgent, type JudgmentAgentCost } from "./judgment-cost.js";
import { dayScanFailure, ownerRuleDayScanStart } from "./owner-rule-day-scan-start.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgment-entry.js";
import type { SessionUsageScan } from "./session-usage-reads.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The day's judgment calls and tokens as a report states them. */
export interface JudgmentCostSection {
  /** `absent`: no call was recorded on the day. `skipped`: lines that did not read as a call. */
  calls:
    | { status: "read"; skipped: number }
    | { status: "absent" }
    | { status: "unreadable"; reason: string };
  /** The usage scan's event range, as an action check section names its own. */
  usage:
    | { status: "read"; afterSeq: number; throughSeq: number | null }
    | { status: "unreadable"; reason: string };
  agents: JudgmentAgentCost[];
}

/** What the section reads of an earlier report: when it was read and how far its scan went. */
export interface EarlierJudgmentCostReport {
  readAt: string;
  judgmentCost?: JudgmentCostSection;
}

async function usageOf(input: {
  day: string;
  earlierReport: (day: string) => Promise<EarlierJudgmentCostReport | null>;
  scan: (window: { from: string; to: string; afterSeq: number }) => Promise<SessionUsageScan>;
}): Promise<SessionUsageScan | { reason: string }> {
  const from = Date.parse(`${input.day}T00:00:00.000Z`);
  try {
    const afterSeq = await ownerRuleDayScanStart(input.day, from, async (day) => {
      const report = await input.earlierReport(day);
      const usage = report?.judgmentCost?.usage;
      if (usage?.status !== "read") return null;
      return { readAt: report!.readAt, throughSeq: usage.throughSeq };
    });
    return await input.scan({
      from: new Date(from).toISOString(),
      to: new Date(from + DAY_MS).toISOString(),
      afterSeq,
    });
  } catch (error) {
    return { reason: dayScanFailure(error) };
  }
}

/** The day's judgment cost per agent, from the calls recorded under `root` and the usage scan. */
export async function judgmentCostSection(input: {
  root: string;
  day: string;
  entries: readonly TurnJudgmentEntry[];
  earlierReport: (day: string) => Promise<EarlierJudgmentCostReport | null>;
  scan: (window: { from: string; to: string; afterSeq: number }) => Promise<SessionUsageScan>;
}): Promise<JudgmentCostSection> {
  const [calls, usage] = await Promise.all([
    readJudgmentCalls(input.root, input.day),
    usageOf(input),
  ]);
  return {
    calls: calls.status === "read" ? { status: "read", skipped: calls.skipped } : calls,
    usage:
      "reason" in usage
        ? { status: "unreadable", reason: usage.reason }
        : { status: "read", afterSeq: usage.afterSeq, throughSeq: usage.throughSeq },
    agents: judgmentCostByAgent({
      day: input.day,
      entries: input.entries,
      calls: calls.status === "read" ? calls.calls : null,
      usage: "reason" in usage ? null : usage.sessions,
    }),
  };
}
