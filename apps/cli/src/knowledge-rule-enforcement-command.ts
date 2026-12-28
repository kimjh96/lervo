// ADR-0743: `lervo knowledge rules enforcement` lists where each owner rule in force is checked,
// and `enforcement set` stores one rule's profile, or every profile of a `--from` file, as one new
// store version; `lervo knowledge rules report` shows one row per rule for a UTC day with what each
// point recorded, and how often a confirmed violation proved wrong in a sample (ADR-0924). A point whose results Lervo does not record says so, never a count it did not see.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleEnforcementLines,
  knowledgeRuleUncoveredActions,
  knowledgeRuleUnenforced,
  OWNER_RULE_JUDGMENT_ERROR_SAMPLE,
  OWNER_RULE_JUDGMENT_ERROR_TEXT,
} from "@lervo/repository-knowledge";
import {
  OWNER_RULE_REPORT_RETENTION_DAYS,
  judgmentCostSection,
  readRuleDeliveries,
  readSendBackRecords,
  ruleDeliverySection,
  ruleSendBackSection,
  ownerRuleActionCheckSection,
  ownerRuleDayReport,
  ownerRuleReportDay,
  readActionCheckRecords,
  readOwnerRuleDayReport,
  readOwnerRulePointResults,
  readReportedRules,
  readTurnJudgments,
  recordKnowledgeRuleEnforcements,
  reportedRuleInForce,
  TURN_JUDGMENT_RETENTION_MS,
  type KnowledgeRuleEnforcementProfileInput,
  type KnowledgeRuleRestorer,
  type OwnerRuleDayReport,
  type ReportedRules,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { actionCheckLines } from "./knowledge-rule-action-check-lines.js";
import { ruleDeliveryLines } from "./knowledge-rule-delivery-lines.js";
import { agentInstructionLines } from "./knowledge-rule-instruction-lines.js";
import { judgmentCostLines } from "./knowledge-rule-judgment-cost-lines.js";
import { ruleSendBackLines } from "./knowledge-rule-send-back-lines.js";
import { readSessionUsage } from "./session-usage-read.js";
import {
  EnforcementUsageError,
  enforcementProfile,
  readEnforcementProfiles,
} from "./knowledge-rule-enforcement-input.js";
import { terminalConfirmation, type TerminalConfirmation } from "./terminal-confirmation.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { turnJudgeCountText } from "./turn-judge-count-text.js";
import type { CliIo } from "./types.js";

export { parseEnforcementPoint } from "./knowledge-rule-enforcement-input.js";

export const knowledgeRuleEnforcementUsage = [
  "  lervo knowledge rules enforcement [set <rule-id> (--point <point>[=<check>]... [--no-mechanism <point>...] | --none <permission|policy|no_mechanism>) [--drop-denial] [--evidence <evt_…|sha256:…>...]] [--root <path>] [--json]",
  '  lervo knowledge rules enforcement set --from <file> [--evidence <evt_…|sha256:…>...] [--root <path>] [--json]   (file: { "rules": [{ "ruleId", "points": ["<point>[=<check>]"], "noMechanism": ["<point>"], "none": "<reason>", "dropDenials": true }] }, stored as one version)',
  "    A tool_call point names its check: a denial (deny path <path>) or what the turn judge reads; a work_record point names its denial (deny codex_implementation). A denial the profile holds is left out only with --drop-denial (dropDenials in a file).",
  "  lervo knowledge rules report [--day <YYYY-MM-DD>] [--root <path>] [--json]",
].join("\n");

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Who the profiles are recorded as. With evidence they are Lervo's; without, only a person at an
 * interactive terminal who answers `yes` records them as the owner's own decision.
 */
async function enforcementDecider(
  ruleIds: readonly string[],
  evidence: readonly string[],
  confirm: TerminalConfirmation,
): Promise<KnowledgeRuleRestorer> {
  if (evidence.length > 0) return { by: "lervo", evidenceRefs: evidence };
  const answer = await confirm(
    `Record where owner ${ruleIds.length === 1 ? "rule" : "rules"} ${ruleIds.join(", ")} ${ruleIds.length === 1 ? "is" : "are"} enforced, as your own decision? Type yes to confirm: `,
  );
  if (answer === null)
    throw new EnforcementUsageError(
      "Without an interactive terminal, an enforcement profile is recorded as Lervo and needs its evidence: name it with --evidence <evt_…|sha256:…>. Nothing was changed.",
    );
  if (!answer) throw new EnforcementUsageError("It was not confirmed. Nothing was changed.");
  return { by: "owner" };
}

export function formatRuleEnforcement(reported: ReportedRules): string {
  const lines: string[] = [];
  for (const rule of reported.rules.filter(reportedRuleInForce)) {
    const enforcement = rule.enforcement ?? null;
    const unenforced = knowledgeRuleUnenforced(enforcement, rule.scope.actions);
    lines.push(
      `${rule.ruleId}  ${rule.title}${unenforced === null ? "" : `  [owner_rule_unenforced: ${unenforced}]`}`,
    );
    if (enforcement === null)
      lines.push("  not decided for its current text; the turn judge reads it at every Stop");
    else {
      for (const line of knowledgeRuleEnforcementLines(enforcement)) lines.push(`  ${line}`);
      const uncovered = knowledgeRuleUncoveredActions(rule.scope.actions, enforcement);
      if (uncovered.length > 0)
        lines.push(`  no point acts on its scope's ${uncovered.join(", ")}`);
    }
  }
  if (lines.length === 0) lines.push("No owner rule is in force.");
  if (reported.unreadable.length > 0)
    lines.push(`Not readable, so not shown: ${reported.unreadable.join(", ")}`);
  return `${lines.join("\n")}\n`;
}

interface EnforcementSetValues {
  point?: string[];
  "no-mechanism"?: string[];
  none?: string;
  "drop-denial"?: boolean;
  from?: string;
  evidence?: string[];
  root?: string;
  json?: boolean;
}

/** The profiles `set` is given: one rule's options, or a `--from` file and nothing else. */
async function givenProfiles(
  ruleId: string | undefined,
  values: EnforcementSetValues,
  cwd: string,
): Promise<KnowledgeRuleEnforcementProfileInput[]> {
  if (values.from === undefined) {
    if (ruleId === undefined)
      throw new EnforcementUsageError(
        "Name the rule: enforcement set <rule-id>, or --from <file>.",
      );
    return [
      enforcementProfile(ruleId, {
        ...(values.point === undefined ? {} : { point: values.point }),
        ...(values["no-mechanism"] === undefined ? {} : { noMechanism: values["no-mechanism"] }),
        ...(values.none === undefined ? {} : { none: values.none }),
        ...(values["drop-denial"] === true ? { dropDenials: true } : {}),
      }),
    ];
  }
  if (
    ruleId !== undefined ||
    values.point !== undefined ||
    values["no-mechanism"] !== undefined ||
    values.none !== undefined ||
    values["drop-denial"] !== undefined
  )
    throw new EnforcementUsageError(
      "--from names every rule and its profile; give no rule ID, --point, --no-mechanism, --none, or --drop-denial with it.",
    );
  return readEnforcementProfiles(resolve(cwd, values.from));
}

async function runEnforcementSet(
  ruleId: string | undefined,
  values: EnforcementSetValues,
  io: CliIo,
  confirm: TerminalConfirmation,
): Promise<number> {
  const profiles = await givenProfiles(ruleId, values, io.cwd);
  const ruleIds = profiles.map((profile) => profile.ruleId);
  const decider = await enforcementDecider(ruleIds, values.evidence ?? [], confirm);
  const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const result = await recordKnowledgeRuleEnforcements(storage, { profiles, decider });
    io.stdout(
      values.from === undefined
        ? oneRuleOutput(ruleIds[0]!, result, values.json === true)
        : values.json === true
          ? `${JSON.stringify(result, null, 2)}\n`
          : manyRulesText(result),
    );
    return 0;
  } finally {
    await storage.close();
  }
}

type StoredEnforcements = Awaited<ReturnType<typeof recordKnowledgeRuleEnforcements>>;

function oneRuleOutput(ruleId: string, result: StoredEnforcements, json: boolean): string {
  const [stored] = result.stored;
  const held =
    result.version === null || stored === undefined
      ? null
      : { version: result.version, enforcement: stored.enforcement };
  if (json)
    return `${JSON.stringify({ ruleId, stored: held !== null, ...(held ?? {}) }, null, 2)}\n`;
  return held === null
    ? `Rule ${ruleId} already has this enforcement profile; nothing was stored.\n`
    : `Stored where rule ${ruleId} is enforced at knowledge version ${held.version}: ${knowledgeRuleEnforcementLines(held.enforcement).join(" · ")}.\n`;
}

function manyRulesText(result: StoredEnforcements): string {
  const lines =
    result.version === null
      ? ["Every rule already has this enforcement profile; nothing was stored."]
      : [
          `Stored where ${result.stored.length} owner ${result.stored.length === 1 ? "rule is" : "rules are"} enforced at knowledge version ${result.version}:`,
          ...result.stored.map(
            ({ ruleId, enforcement }) =>
              `  ${ruleId}: ${knowledgeRuleEnforcementLines(enforcement).join(" · ")}`,
          ),
        ];
  if (result.version !== null && result.unchanged.length > 0)
    lines.push(`Already held, so not stored again: ${result.unchanged.join(", ")}`);
  return `${lines.join("\n")}\n`;
}

/** `lervo knowledge rules enforcement [set <rule-id> ...]`. */
export async function runKnowledgeRuleEnforcement(
  args: string[],
  io: CliIo,
  confirm: TerminalConfirmation = terminalConfirmation,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        point: { type: "string", multiple: true },
        "no-mechanism": { type: "string", multiple: true },
        none: { type: "string" },
        "drop-denial": { type: "boolean" },
        from: { type: "string" },
        evidence: { type: "string", multiple: true },
        root: { type: "string" },
        json: { type: "boolean" },
      },
    });
    if (positionals[0] === "set")
      return await runEnforcementSet(positionals[1], values, io, confirm);
    if (positionals.length > 0)
      throw new EnforcementUsageError(`Unknown enforcement subcommand: ${positionals[0]}.`);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const reported = await readReportedRules(roots.evidenceRoot);
    io.stdout(json ? `${JSON.stringify(reported, null, 2)}\n` : formatRuleEnforcement(reported));
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage: knowledgeRuleEnforcementUsage });
    return 1;
  }
}

type ReportPoint = NonNullable<OwnerRuleDayReport["rules"][number]["points"]>[number];

/** A point's recorded counts and its note; a count that could not be read is not shown as zero. */
const pointLine = (point: ReportPoint) => {
  const counts = (["refused", "kept", "violated"] as const)
    .filter((outcome) => typeof point[outcome] === "number")
    .map((outcome) => `${outcome} ${point[outcome]}`);
  return [...counts, ...(point.note === null ? [] : [point.note])].join(" · ");
};

const countLine = (row: OwnerRuleDayReport["rules"][number]) => turnJudgeCountText(row.turnJudge);

export function formatOwnerRuleDayReport(report: OwnerRuleDayReport): string {
  const { turns } = report;
  const lines = [
    `Owner rules on ${report.day} (UTC), read at ${report.readAt}: ${turns.judged} turns judged, ${turns.unchecked} unchecked, ${turns.unjudged} unjudged, ${turns.pending} pending.`,
  ];
  if (
    report.rules.some((row) => row.turnJudge.violated > 0) ||
    report.instructions?.agents.some((agent) => agent.brokenTurns > 0)
  )
    lines.push(OWNER_RULE_JUDGMENT_ERROR_TEXT);
  for (const row of report.rules) {
    lines.push(
      `${row.ruleId}  ${row.title ?? "(no longer in force)"}${row.unenforced === null ? "" : `  [owner_rule_unenforced: ${row.unenforced}]`}`,
    );
    if (row.points === null) {
      if (row.none !== null) lines.push(`  none (${row.none})`);
      else if (row.inForce) lines.push("  no enforcement profile for its current text");
      if (row.turnJudge.given > 0) lines.push(`  turn judge: ${countLine(row)}`);
      continue;
    }
    for (const point of row.points) {
      const name = point.check === "" ? point.point : `${point.point}: ${point.check}`;
      lines.push(`  ${name}: ${point.counted ? countLine(row) : pointLine(point)}`);
    }
    for (const point of row.noMechanism) lines.push(`  ${point}: no_mechanism`);
    if (!row.points.some((point) => point.counted) && row.turnJudge.given > 0)
      lines.push(`  turn judge: ${countLine(row)}`);
  }
  if (report.unreadable.length > 0)
    lines.push(`Not readable, so not shown: ${report.unreadable.join(", ")}`);
  const results = report.pointResults;
  if (results?.status === "unreadable")
    lines.push("The day's point results could not be read, so none is counted.");
  else if (results !== undefined && results.skipped > 0)
    lines.push(
      `The day's point result record had ${results.skipped} lines that did not read, not counted.`,
    );
  if (report.ci?.status === "read")
    lines.push(`CI jobs read when the report was written: ${report.ci.results} new results.`);
  else if (report.ci?.status === "unreadable")
    lines.push(`CI jobs could not be read when the report was written: ${report.ci.reason}.`);
  if (report.escalation === null)
    lines.push("Escalation steps (ADR-0744): not recorded when this report was written.");
  else if (report.escalation.length === 0)
    lines.push(
      "Escalation steps (ADR-0744): no agent broke one rule in a second turn within a day.",
    );
  else
    lines.push(
      "Escalation steps (ADR-0744):",
      ...report.escalation.map(
        (row) => `  ${row.agentId} · ${row.ruleId} · step ${row.step} at ${row.reachedAt}`,
      ),
    );
  lines.push(...actionCheckLines(report.actionChecks));
  lines.push(...judgmentCostLines(report.judgmentCost));
  lines.push(...ruleDeliveryLines(report.ruleDeliveries));
  lines.push(...agentInstructionLines(report.instructions));
  lines.push(...ruleSendBackLines(report.sendBacks));
  return `${lines.join("\n")}\n`;
}

/** The day `--day` names; one that is no day is a fault of the line. */
function reportDayOf(value: string | undefined, now: Date): string {
  try {
    return ownerRuleReportDay(value, now);
  } catch (error) {
    throw new CommandUsageError("--day takes a UTC date such as 2026-12-06.", { cause: error });
  }
}

/** `lervo knowledge rules report [--day <YYYY-MM-DD>] [--root <path>] [--json]`. */
export async function runKnowledgeRuleReport(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: { day: { type: "string" }, root: { type: "string" }, json: { type: "boolean" } },
    });
    const now = new Date();
    const day = reportDayOf(values.day, now);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    // The judgment record keeps a week; an older day is only in the report the resident wrote.
    const kept = Date.parse(`${day}T00:00:00.000Z`) >= now.getTime() - TURN_JUDGMENT_RETENTION_MS;
    const root = roots.evidenceRoot;
    const entries = kept ? await readTurnJudgments(root, now) : [];
    const report = kept
      ? ownerRuleDayReport({
          day,
          entries,
          ...(await readReportedRules(root)),
          pointResults: await readOwnerRulePointResults(root, day),
          actionChecks: await ownerRuleActionCheckSection({
            day,
            entries,
            earlierReport: (earlier) => readOwnerRuleDayReport(root, earlier),
            scan: (window) => readActionCheckRecords(root, window),
          }),
          judgmentCost: await judgmentCostSection({
            root,
            day,
            entries,
            earlierReport: (earlier) => readOwnerRuleDayReport(root, earlier),
            scan: (window) => readSessionUsage(root, window),
          }),
          ruleDeliveries: await ruleDeliverySection({
            day,
            earlierReport: (earlier) => readOwnerRuleDayReport(root, earlier),
            scan: (window) => readRuleDeliveries(root, window),
          }),
          sendBacks: await ruleSendBackSection({
            day,
            entries,
            read: (since) => readSendBackRecords(root, since),
          }),
          now,
        })
      : await readOwnerRuleDayReport(root, day);
    if (report === null)
      throw new CommandFailure(
        "rule_report_not_kept",
        `The judgment record keeps ${TURN_JUDGMENT_RETENTION_MS / DAY_MS} days and the daily reports ${OWNER_RULE_REPORT_RETENTION_DAYS}, and no report is kept for ${day}.`,
      );
    io.stdout(
      json
        ? `${JSON.stringify({ ...report, judgmentErrorSample: OWNER_RULE_JUDGMENT_ERROR_SAMPLE }, null, 2)}\n`
        : formatOwnerRuleDayReport(report),
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage: knowledgeRuleEnforcementUsage });
    return 1;
  }
}
