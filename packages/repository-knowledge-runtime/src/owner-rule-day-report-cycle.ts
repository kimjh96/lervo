// ADR-0743: how the knowledge resident writes the previous UTC day's rule report: once, after the
// day's CI jobs were read, and with the reports past their retention removed.
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { JudgmentCostSection } from "./judgment-cost-section.js";
import type { ActionCheckScan } from "./owner-rule-action-check-reads.js";
import {
  actionCheckWindow,
  ownerRuleActionCheckSection,
} from "./owner-rule-action-check-section.js";
import type { OwnerRuleCiRead } from "./owner-rule-ci-results.js";
import { ownerRuleCiUnread } from "./owner-rule-ci-unread.js";
import {
  OWNER_RULE_REPORT_RETENTION_DAYS,
  OWNER_RULE_REPORTS_DIRECTORY,
  ownerRuleDayReport,
  ownerRuleDayReportPath,
  ownerRuleReportDay,
  readOwnerRuleDayReport,
  reportedRuleInForce,
  type OwnerRuleDayReport,
  type ReportedRule,
  type ReportedRules,
} from "./owner-rule-day-report.js";
import { readOwnerRulePointResults } from "./owner-rule-point-results.js";
import type { RuleSendBackSection } from "./owner-rule-send-back-section.js";
import { readTurnJudgmentRecord, type TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";
import type { RuleDeliverySection } from "./rule-delivery-section.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A written report's file name: its UTC day. */
const REPORT_FILE = /^\d{4}-\d{2}-\d{2}\.json$/u;

async function writeReport(root: string, report: OwnerRuleDayReport): Promise<void> {
  let directory = resolve(root);
  for (const part of OWNER_RULE_REPORTS_DIRECTORY.split("/")) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const observed = await lstat(directory);
    if (!observed.isDirectory() || observed.isSymbolicLink())
      throw new Error("The rule report directory is invalid.");
  }
  const temporary = resolve(directory, `.${report.day}-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, ownerRuleDayReportPath(root, report.day));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export type OwnerRuleDayReportCycleResult =
  | { status: "written"; day: string; pruned: number }
  | { status: "present" | "judgments_unreadable"; day: string }
  /** The day's action checks are counted only once checks of its last actions can have arrived. */
  | { status: "waiting"; day: string; until: string }
  /** The resident still reads the day's CI jobs outside the cycle; the end of that wakes a cycle. */
  | { status: "waiting_for_ci"; day: string };

/** Removes the reports of days before the retention window; other files are left as they are. */
async function pruneReports(root: string, day: string): Promise<number> {
  const oldest = new Date(
    Date.parse(`${day}T00:00:00.000Z`) - (OWNER_RULE_REPORT_RETENTION_DAYS - 1) * DAY_MS,
  )
    .toISOString()
    .slice(0, 10);
  const names = await readdir(resolve(root, OWNER_RULE_REPORTS_DIRECTORY));
  const old = names.filter((name) => REPORT_FILE.test(name) && name < `${oldest}.json`);
  await Promise.all(old.map((name) => rm(resolve(root, OWNER_RULE_REPORTS_DIRECTORY, name))));
  return old.length;
}

/**
 * Writes the previous UTC day's report once (ADR-0743). A report already written for that day is
 * left as it is. A store or a judgment record that cannot be read writes nothing, and the next
 * cycle tries again, since a report written without the judgments would stand for the day; a rule
 * that cannot be read is named in the report, never left out unseen. With `actionChecks`, the
 * report waits until the pair window after the day has passed, so an action that began at the
 * day's end is counted with the checks that came after midnight. It also waits for the reading of
 * the day's CI jobs, and asks for that before any store scan, so a cycle that waits scans nothing.
 */
export async function runOwnerRuleDayReportCycle(input: {
  root: string;
  now: Date;
  rules: () => Promise<ReportedRules>;
  /** Records the day's CI results of the rules in force and says how they were read. */
  ci?: (
    day: string,
    rules: readonly ReportedRule[],
  ) => Promise<OwnerRuleCiRead | { status: "waiting" }>;
  /** Reads the action check records of a window from the knowledge store (ADR-0855). */
  actionChecks?: (window: {
    from: string;
    to: string;
    afterSeq: number;
  }) => Promise<ActionCheckScan>;
  /** Counts the day's judgment calls and tokens (ADR-0875). */
  judgmentCost?: (
    day: string,
    entries: readonly TurnJudgmentEntry[],
  ) => Promise<JudgmentCostSection>;
  /** Counts the day's rule reach (ADR-0853). */
  ruleDeliveries?: (day: string) => Promise<RuleDeliverySection>;
  /** Counts the day's breaks sent back by either path (ADR-0945). */
  sendBacks?: (day: string, entries: readonly TurnJudgmentEntry[]) => Promise<RuleSendBackSection>;
}): Promise<OwnerRuleDayReportCycleResult> {
  const day = ownerRuleReportDay(undefined, input.now);
  if ((await lstat(ownerRuleDayReportPath(input.root, day)).catch(() => null)) !== null)
    return { status: "present", day };
  const until = actionCheckWindow(day).to;
  if (input.actionChecks !== undefined && input.now.getTime() < Date.parse(until))
    return { status: "waiting", day, until };
  const [record, rules] = await Promise.all([
    readTurnJudgmentRecord(input.root, input.now),
    input.rules(),
  ]);
  if (record.status === "unreadable") return { status: "judgments_unreadable", day };
  // The CI results go into the day's point results before they are read for the report. They come
  // from runs already on this Mac: a read of unbounded time here would part the store scans below
  // from the report's read time, which bounds where a later day's scans start.
  const ci = await input
    .ci?.(day, rules.rules.filter(reportedRuleInForce))
    .catch(() => ownerRuleCiUnread("ci_read_failed"));
  if (ci?.status === "waiting") return { status: "waiting_for_ci", day };
  const scan = input.actionChecks;
  const actionChecks =
    scan === undefined
      ? undefined
      : await ownerRuleActionCheckSection({
          day,
          entries: record.entries,
          earlierReport: (earlier) => readOwnerRuleDayReport(input.root, earlier),
          scan,
        });
  const judgmentCost = await input.judgmentCost?.(day, record.entries);
  const ruleDeliveries = await input.ruleDeliveries?.(day);
  const sendBacks = await input.sendBacks?.(day, record.entries);
  const pointResults = await readOwnerRulePointResults(input.root, day);
  await writeReport(
    input.root,
    ownerRuleDayReport({
      day,
      entries: record.entries,
      ...rules,
      pointResults,
      ci,
      actionChecks,
      judgmentCost,
      ruleDeliveries,
      sendBacks,
      now: input.now,
    }),
  );
  return { status: "written", day, pruned: await pruneReports(input.root, day) };
}
