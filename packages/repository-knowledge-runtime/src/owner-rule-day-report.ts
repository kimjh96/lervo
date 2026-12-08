// ADR-0743, "A daily report per rule": one row per owner rule for a UTC day, with its enforcement
// points and what each point recorded. The turn judge's counts come from the host-private judgment
// record, and a `tool_call` or `work_record` denial's refusals from the point result record; a
// point whose results Lervo does not record shows that it does not, never a count it did not see.
// The knowledge resident writes the previous day's report once.
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleCallDenial,
  knowledgeRuleMoveDenial,
  knowledgeRuleUnenforced,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleEnforcementPointKind,
  type KnowledgeRuleProfile,
  type KnowledgeRuleUnenforcedReason,
} from "@lervo/repository-knowledge";

import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";
import {
  readOwnerRulePointResults,
  type OwnerRulePointResult,
} from "./owner-rule-point-results.js";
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

export interface OwnerRuleDayReportPoint {
  point: KnowledgeRuleEnforcementPointKind;
  check: string;
  /**
   * Whether the row's `turnJudge` counts are this point's: true for `turn_words`. Every other
   * point's results are not in a record Lervo keeps yet, and `note` says so.
   */
  counted: boolean;
  /**
   * The calls a `tool_call` denial, or the moves a `work_record` denial, refused that day; null
   * when the day's point result record could not be read, and absent when the point is not a
   * denial or in a report written before it.
   */
  refused?: number | null;
  note: string | null;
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
}

const NOTES: Record<Exclude<KnowledgeRuleEnforcementPointKind, "turn_words">, string> = {
  tool_call: "delivers the rule at the call; no call is refused",
  work_record: "names no move denial; no move is refused",
  review: "review verdicts are not recorded by Lervo yet",
  ci: "not recorded by Lervo",
};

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

function pointsOf(
  ruleId: string,
  enforcement: KnowledgeRuleEnforcement,
  results: readonly OwnerRulePointResult[] | "unreadable",
): OwnerRuleDayReportPoint[] {
  return enforcement.points.map(({ point, check }): OwnerRuleDayReportPoint => {
    if (point === "turn_words") return { point, check, counted: true, note: null };
    const denial =
      point === "tool_call"
        ? knowledgeRuleCallDenial(check)
        : point === "work_record"
          ? knowledgeRuleMoveDenial(check)
          : null;
    if (denial === null || denial === "invalid")
      return { point, check, counted: false, note: NOTES[point] };
    if (results === "unreadable")
      return { point, check, counted: false, refused: null, note: "refusals could not be read" };
    const refused = results.filter(
      (result) => result.ruleId === ruleId && result.point === point && result.check === check,
    ).length;
    const allowed = point === "tool_call" ? "allowed calls" : "allowed moves";
    return { point, check, counted: false, refused, note: `${allowed} are not counted` };
  });
}

export type ReportedRule = Pick<KnowledgeRuleProfile, "ruleId" | "title" | "state" | "enforcement">;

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
        points: enforcement === null ? null : pointsOf(rule.ruleId, enforcement, results),
        none: enforcement?.none ?? null,
        noMechanism: enforcement?.noMechanism ?? [],
        unenforced: knowledgeRuleUnenforced(enforcement),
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
  | { status: "present" | "judgments_unreadable"; day: string };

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
 * that cannot be read is named in the report, never left out unseen.
 */
export async function runOwnerRuleDayReportCycle(input: {
  root: string;
  now: Date;
  rules: () => Promise<ReportedRules>;
}): Promise<OwnerRuleDayReportCycleResult> {
  const day = ownerRuleReportDay(undefined, input.now);
  if ((await lstat(ownerRuleDayReportPath(input.root, day)).catch(() => null)) !== null)
    return { status: "present", day };
  const [record, rules, pointResults] = await Promise.all([
    readTurnJudgmentRecord(input.root, input.now),
    input.rules(),
    readOwnerRulePointResults(input.root, day),
  ]);
  if (record.status === "unreadable") return { status: "judgments_unreadable", day };
  await writeReport(
    input.root,
    ownerRuleDayReport({ day, entries: record.entries, ...rules, pointResults, now: input.now }),
  );
  return { status: "written", day, pruned: await pruneReports(input.root, day) };
}
