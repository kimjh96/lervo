// ADR-0743, "A daily report per rule": one row per owner rule for a UTC day, with its enforcement
// points and what each point recorded. The turn judge's counts come from the host-private judgment
// record, and every other point's from the point result record (owner-rule-day-report-points.ts);
// a point whose results Lervo does not record shows that it does not, never a count it did not
// see. The knowledge resident reads the day's CI jobs, then writes the previous day's report once.
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleUnenforced,
  type KnowledgeRuleEnforcementPointKind,
  type KnowledgeRuleProfile,
  type KnowledgeRuleUnenforcedReason,
} from "@lervo/repository-knowledge";

import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";
import type { ActionCheckScan } from "./owner-rule-action-check-reads.js";
import {
  actionCheckWindow,
  ownerRuleActionCheckSection,
  type OwnerRuleActionCheckSection,
} from "./owner-rule-action-check-section.js";
import type { JudgmentCostSection } from "./judgment-cost-section.js";
import type { OwnerRuleCiRead } from "./owner-rule-ci-results.js";
import {
  ownerRuleDayReportPoints,
  type OwnerRuleDayReportPoint,
} from "./owner-rule-day-report-points.js";
import { readOwnerRulePointResults } from "./owner-rule-point-results.js";
import type { RuleDeliverySection } from "./rule-delivery-section.js";
import { ownerRuleEscalations, type OwnerRuleEscalation } from "./owner-rule-repeats.js";
import { readTurnJudgmentRecord, type TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
export const OWNER_RULE_REPORTS_DIRECTORY = ".lervo/state/knowledge/rule-reports";
/** Days of reports kept: one file a day stays a bounded set, never an archive that only grows. */
export const OWNER_RULE_REPORT_RETENTION_DAYS = 90;

/** What the turn judge answered for a rule over the day's turns. */
export interface OwnerRuleTurnJudgeCounts {
  /** Turns that gave the rule to the judge. */
  given: number;
  /** Turns whose judgment decided the rule: kept, violated, or cleared by the check. */
  checked: number;
  kept: number;
  violated: number;
  cleared: number;
  not_judgeable: number;
  unchecked: number;
}

/** The day's point result record as a report read it: how many lines it skipped, or unreadable. */
export type OwnerRuleDayReportPointResults =
  { status: "read"; skipped: number } | { status: "unreadable" };

export interface OwnerRuleDayReportRow {
  ruleId: string;
  title: string | null;
  /** False for a rule the day's judgments name that is no longer in force. */
  inForce: boolean;
  /** Null when no enforcement profile was decided for the rule's current text. */
  points: OwnerRuleDayReportPoint[] | null;
  none: KnowledgeRuleUnenforcedReason | null;
  noMechanism: KnowledgeRuleEnforcementPointKind[];
  /** Why `owner_rule_unenforced` lists the rule, or null. */
  unenforced: ReturnType<typeof knowledgeRuleUnenforced>;
  turnJudge: OwnerRuleTurnJudgeCounts;
}

export interface OwnerRuleDayReport {
  schemaVersion: 1;
  /** The UTC day, `YYYY-MM-DD`. */
  day: string;
  from: string;
  to: string;
  /** When the report was read; a turn still unchecked then may be judged later. */
  readAt: string;
  turns: Record<TurnJudgmentEntry["status"], number>;
  rules: OwnerRuleDayReportRow[];
  /** Rules the store holds whose text or profile could not be read, so no row shows them. */
  unreadable: string[];
  /**
   * ADR-0744: each agent that reached step 2 or 3 on a rule in the day, at its highest step. Null in
   * a report written before the steps were recorded, so no agent is shown as below them.
   */
  escalation: OwnerRuleEscalation[] | null;
  /** The point result record the counts came from; absent in a report written before it. */
  pointResults?: OwnerRuleDayReportPointResults;
  /**
   * How the resident read the day's CI jobs before it wrote the report; absent in a report read on
   * demand, and in one written before Lervo read them.
   */
  ci?: OwnerRuleCiRead;
  /**
   * ADR-0855 section 6: the day's consequential actions per agent and how their checks ended;
   * absent in a report written before Lervo counted them.
   */
  actionChecks?: OwnerRuleActionCheckSection;
  /** ADR-0875: the day's judgment calls and tokens; absent in a report written before it. */
  judgmentCost?: JudgmentCostSection;
  /** ADR-0853: what the day's rule deliveries carried, and before which writes; absent as above. */
  ruleDeliveries?: RuleDeliverySection;
}

/** The UTC day `value` names, or the day before `now` when it names none. */
export function ownerRuleReportDay(value: string | undefined, now: Date): string {
  if (value === undefined) return new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
  if (!DAY.test(value) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value)
    throw new Error("--day takes a UTC date such as 2026-12-06.");
  return value;
}

const emptyCounts = (): OwnerRuleTurnJudgeCounts => ({
  given: 0,
  checked: 0,
  kept: 0,
  violated: 0,
  cleared: 0,
  not_judgeable: 0,
  unchecked: 0,
});

export type { OwnerRuleDayReportPoint };

export type ReportedRule = Pick<
  KnowledgeRuleProfile,
  "ruleId" | "title" | "state" | "scope" | "enforcement"
>;

/**
 * Whether a reported rule is in force: neither superseded nor retired. A dormant rule still is.
 * The report, the enforcement list, and `owner_rule_unenforced` all read rules through it.
 */
export function reportedRuleInForce(rule: Pick<ReportedRule, "state">): boolean {
  return rule.state !== "superseded" && rule.state !== "retired";
}

/** The rules a report reads: those in force and dormant, and the ones that could not be read. */
export interface ReportedRules {
  rules: readonly ReportedRule[];
  unreadable: readonly string[];
}

/** The project's owner rules with their profiles, from the store this checkout reads. */
export async function readReportedRules(root: string): Promise<ReportedRules> {
  const storage = await openReadOnlyKnowledgeStoreStorage(root);
  try {
    const { rules, unreadable } = await readDeliverableKnowledgeRules(storage, root);
    return { rules, unreadable };
  } finally {
    await storage.close().catch(() => undefined);
  }
}

/** The day's report from the judgment record and the rules in force with their profiles. */
export function ownerRuleDayReport(input: {
  day: string;
  entries: readonly TurnJudgmentEntry[];
  rules: readonly ReportedRule[];
  unreadable: readonly string[];
  /** The day's point results, from `readOwnerRulePointResults`. */
  pointResults: Awaited<ReturnType<typeof readOwnerRulePointResults>>;
  /** How the resident read the day's CI jobs; absent for a report read on demand. */
  ci?: OwnerRuleCiRead | undefined;
  /** The day's action checks, from `ownerRuleActionCheckSection`. */
  actionChecks?: OwnerRuleActionCheckSection | undefined;
  /** The day's judgment calls and tokens, from `judgmentCostSection`. */
  judgmentCost?: JudgmentCostSection | undefined;
  /** The day's rule reach, from `ruleDeliverySection`. */
  ruleDeliveries?: RuleDeliverySection | undefined;
  now: Date;
}): OwnerRuleDayReport {
  const results = input.pointResults === "unreadable" ? "unreadable" : input.pointResults.results;
  const from = Date.parse(`${input.day}T00:00:00.000Z`);
  const entries = input.entries.filter((entry) => {
    const at = Date.parse(entry.at);
    return at >= from && at < from + DAY_MS;
  });
  const turns = { pending: 0, judged: 0, unchecked: 0, unjudged: 0 };
  const counts = new Map<string, OwnerRuleTurnJudgeCounts>();
  for (const entry of entries) {
    turns[entry.status] += 1;
    for (const { ruleId, result } of entry.rules) {
      const count = counts.get(ruleId) ?? emptyCounts();
      count.given += 1;
      count[result] += 1;
      if (result === "kept" || result === "violated" || result === "cleared") count.checked += 1;
      counts.set(ruleId, count);
    }
  }
  const inForce = input.rules.filter(reportedRuleInForce);
  const known = new Set(inForce.map((rule) => rule.ruleId));
  const rows: OwnerRuleDayReportRow[] = [
    ...inForce.map((rule) => {
      const enforcement = rule.enforcement ?? null;
      return {
        ruleId: rule.ruleId,
        title: rule.title,
        inForce: true,
        points:
          enforcement === null
            ? null
            : ownerRuleDayReportPoints(rule.ruleId, enforcement, { results, ci: input.ci }),
        none: enforcement?.none ?? null,
        noMechanism: enforcement?.noMechanism ?? [],
        unenforced: knowledgeRuleUnenforced(enforcement, rule.scope.actions),
        turnJudge: counts.get(rule.ruleId) ?? emptyCounts(),
      };
    }),
    ...[...counts.keys()]
      .filter((ruleId) => !known.has(ruleId))
      .map((ruleId) => ({
        ruleId,
        title: null,
        inForce: false,
        points: null,
        none: null,
        noMechanism: [],
        unenforced: null,
        turnJudge: counts.get(ruleId)!,
      })),
  ].sort((left, right) => (left.ruleId < right.ruleId ? -1 : 1));
  return {
    schemaVersion: 1,
    day: input.day,
    from: new Date(from).toISOString(),
    to: new Date(from + DAY_MS).toISOString(),
    readAt: input.now.toISOString(),
    turns,
    rules: rows,
    unreadable: [...input.unreadable].sort(),
    escalation: ownerRuleEscalations(input.entries, from, from + DAY_MS),
    pointResults:
      input.pointResults === "unreadable"
        ? { status: "unreadable" }
        : { status: "read", skipped: input.pointResults.skipped },
    ...(input.ci === undefined ? {} : { ci: input.ci }),
    ...(input.actionChecks === undefined ? {} : { actionChecks: input.actionChecks }),
    ...(input.judgmentCost === undefined ? {} : { judgmentCost: input.judgmentCost }),
    ...(input.ruleDeliveries === undefined ? {} : { ruleDeliveries: input.ruleDeliveries }),
  };
}

/** Where the resident keeps the report of `day`. */
export function ownerRuleDayReportPath(root: string, day: string): string {
  return resolve(root, OWNER_RULE_REPORTS_DIRECTORY, `${day}.json`);
}

/**
 * The report the resident wrote for `day`, or null when none was written. A file that is not a
 * report of that day is refused, never read as one.
 */
export async function readOwnerRuleDayReport(
  root: string,
  day: string,
): Promise<OwnerRuleDayReport | null> {
  const text = await readFile(ownerRuleDayReportPath(root, day), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (text === null) return null;
  const report = JSON.parse(text) as Partial<OwnerRuleDayReport> | null;
  if (report?.schemaVersion !== 1 || report.day !== day || !Array.isArray(report.rules))
    throw new Error(`The rule report for ${day} is not one Lervo wrote.`);
  return report as OwnerRuleDayReport;
}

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
  | { status: "waiting"; day: string; until: string };

/** Removes the reports of days before the retention window; other files are left as they are. */
async function pruneReports(root: string, day: string): Promise<number> {
  const oldest = new Date(
    Date.parse(`${day}T00:00:00.000Z`) - (OWNER_RULE_REPORT_RETENTION_DAYS - 1) * DAY_MS,
  )
    .toISOString()
    .slice(0, 10);
  const names = await readdir(resolve(root, OWNER_RULE_REPORTS_DIRECTORY));
  const old = names.filter(
    (name) =>
      DAY.test(name.slice(0, -".json".length)) && name < `${oldest}.json` && name.endsWith(".json"),
  );
  await Promise.all(old.map((name) => rm(resolve(root, OWNER_RULE_REPORTS_DIRECTORY, name))));
  return old.length;
}

/**
 * Writes the previous UTC day's report once (ADR-0743). A report already written for that day is
 * left as it is. A store or a judgment record that cannot be read writes nothing, and the next
 * cycle tries again, since a report written without the judgments would stand for the day; a rule
 * that cannot be read is named in the report, never left out unseen. With `actionChecks`, the
 * report waits until the pair window after the day has passed, so an action that began at the
 * day's end is counted with the checks that came after midnight.
 */
export async function runOwnerRuleDayReportCycle(input: {
  root: string;
  now: Date;
  rules: () => Promise<ReportedRules>;
  /** Records the day's CI results of the rules in force and says how they were read. */
  ci?: (day: string, rules: readonly ReportedRule[]) => Promise<OwnerRuleCiRead>;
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
  // The store scan runs before the CI read, whose time has no bound: a later day's scan starts
  // after this one's newest record only when this report's read time bounds when it ran.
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
  // The CI results go into the day's point results before they are read for the report.
  const ci =
    input.ci === undefined
      ? undefined
      : await input
          .ci(day, rules.rules.filter(reportedRuleInForce))
          .catch((): OwnerRuleCiRead => ({ status: "unreadable", reason: "the CI read failed" }));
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
      now: input.now,
    }),
  );
  return { status: "written", day, pruned: await pruneReports(input.root, day) };
}
