// ADR-0853: the day report's reach per agent: the turns that wrote, whether every rule their
// writes' scopes select had arrived whole, and the deliveries by what their calls do. The actions
// and their unfinished checks are the action check section's (ADR-0855). A store that cannot be
// read is reported as unreadable with its code, never as a day with no deliveries.
import type { OwnerRuleActionCheckSection } from "./owner-rule-action-check-section.js";
import {
  dayScanFailure,
  ownerRuleDayScanStart,
  type EarlierDayScan,
} from "./owner-rule-day-scan-start.js";
import { ruleDeliveryCounts, type RuleDeliveryCounts } from "./rule-delivery-counts.js";
import type { RuleDeliveryScan, RuleDeliveryWindow } from "./rule-delivery-reads.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RuleDeliveryAgentRow {
  agentId: string | null;
  /** Ended turns that wrote at least one path, or ran a write unchecked, whose paths are not known. */
  writingTurns: number;
  /** Of them, those whose writes' rules had all arrived whole, with nothing left uncounted. */
  heldTurns: number;
  /** Of them, those that wrote before at least one of their rules had arrived whole. */
  missingTurns: number;
  /** Of them, those with a write or a rule that was not checked, and none known missing. */
  unprovenTurns: number;
  /** Paths known written; an unchecked write adds none, so a turn may be counted without one. */
  writtenPaths: number;
  deliveries: RuleDeliveryCounts;
}

export type RuleDeliverySection =
  | {
      status: "read";
      afterSeq: number;
      throughSeq: number | null;
      agents: RuleDeliveryAgentRow[];
    }
  | { status: "unreadable"; reason: string };

/** What a scan reads of an earlier report: when it was read and how far its scans went. */
export interface EarlierRuleDeliveryReport {
  readAt: string;
  ruleDeliveries?: RuleDeliverySection;
  actionChecks?: OwnerRuleActionCheckSection;
}

/** How far an earlier report read the store, by either of its scans, or null when neither says. */
function earlierScan(report: EarlierRuleDeliveryReport | null): EarlierDayScan | null {
  const seqs = [report?.ruleDeliveries, report?.actionChecks].flatMap((section) =>
    section?.status === "read" && section.throughSeq !== null ? [section.throughSeq] : [],
  );
  return seqs.length === 0 ? null : { readAt: report!.readAt, throughSeq: Math.max(...seqs) };
}

/** The sequence number after which every record of `from` or later was appended. */
export function ruleDeliveryScanStart(
  from: Date,
  earlierReport: (day: string) => Promise<EarlierRuleDeliveryReport | null>,
): Promise<number> {
  return ownerRuleDayScanStart(from.toISOString().slice(0, 10), from.getTime(), async (day) =>
    earlierScan(await earlierReport(day)),
  );
}

/** The day's reach per agent, or why the store could not be read. */
export async function ruleDeliverySection(input: {
  day: string;
  earlierReport: (day: string) => Promise<EarlierRuleDeliveryReport | null>;
  scan: (window: RuleDeliveryWindow) => Promise<RuleDeliveryScan>;
}): Promise<RuleDeliverySection> {
  const from = new Date(`${input.day}T00:00:00.000Z`);
  try {
    const scan = await input.scan({
      from: from.toISOString(),
      to: new Date(from.getTime() + DAY_MS).toISOString(),
      afterSeq: await ruleDeliveryScanStart(from, input.earlierReport),
    });
    const agentIds = new Set([...scan.deliveries, ...scan.turns].map((item) => item.agentId));
    return {
      status: "read",
      afterSeq: scan.afterSeq,
      throughSeq: scan.throughSeq,
      agents: [...agentIds]
        .sort((left, right) => ((left ?? "") < (right ?? "") ? -1 : 1))
        .map((agentId) => agentRow(agentId, scan)),
    };
  } catch (error) {
    return { status: "unreadable", reason: dayScanFailure(error) };
  }
}

function agentRow(agentId: string | null, scan: RuleDeliveryScan): RuleDeliveryAgentRow {
  const wrote = scan.turns.filter(
    (turn) => turn.agentId === agentId && turn.writtenPaths + turn.uncheckedWrites > 0,
  );
  const missing = wrote.filter((turn) => turn.missingRules > 0).length;
  const unproven = wrote.filter(
    (turn) => turn.missingRules === 0 && turn.uncheckedWrites + turn.uncountedRules > 0,
  ).length;
  return {
    agentId,
    writingTurns: wrote.length,
    heldTurns: wrote.length - missing - unproven,
    missingTurns: missing,
    unprovenTurns: unproven,
    writtenPaths: wrote.reduce((sum, turn) => sum + turn.writtenPaths, 0),
    deliveries: ruleDeliveryCounts(scan.deliveries.filter((item) => item.agentId === agentId)),
  };
}
