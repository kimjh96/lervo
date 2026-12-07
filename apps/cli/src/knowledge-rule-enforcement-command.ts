// ADR-0743: `lervo knowledge rules enforcement` lists where each owner rule in force is checked,
// and `enforcement set` stores a rule's profile as a new store version; `lervo knowledge rules
// report` shows one row per rule for a UTC day with what each point recorded. A point whose
// results Lervo does not record says so, never a count it did not see.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_RULE_ENFORCEMENT_POINTS,
  KNOWLEDGE_RULE_UNENFORCED_REASONS,
  knowledgeRuleEnforcementLines,
  knowledgeRuleUnenforced,
  type KnowledgeRuleEnforcementPoint,
  type KnowledgeRuleEnforcementPointKind,
  type KnowledgeRuleUnenforcedReason,
} from "@lervo/repository-knowledge";
import {
  OWNER_RULE_REPORT_RETENTION_DAYS,
  ownerRuleDayReport,
  ownerRuleReportDay,
  readOwnerRuleDayReport,
  readOwnerRulePointResults,
  readReportedRules,
  readTurnJudgments,
  recordKnowledgeRuleEnforcement,
  reportedRuleInForce,
  TURN_JUDGMENT_RETENTION_MS,
  type KnowledgeRuleRestorer,
  type OwnerRuleDayReport,
  type ReportedRules,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { terminalConfirmation, type TerminalConfirmation } from "./terminal-confirmation.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const knowledgeRuleEnforcementUsage = [
  "  lervo knowledge rules enforcement [set <rule-id> (--point <point>[=<check>]... [--no-mechanism <point>...] | --none <permission|policy|no_mechanism>) [--evidence <evt_…|sha256:…>...]] [--root <path>] [--json]",
  "  lervo knowledge rules report [--day <YYYY-MM-DD>] [--root <path>] [--json]",
].join("\n");

const POINTS = new Set<string>(KNOWLEDGE_RULE_ENFORCEMENT_POINTS);
const REASONS = new Set<string>(KNOWLEDGE_RULE_UNENFORCED_REASONS);
const DAY_MS = 24 * 60 * 60 * 1000;

class EnforcementUsageError extends Error {}

function pointKind(value: string, option: string): KnowledgeRuleEnforcementPointKind {
  if (!POINTS.has(value))
    throw new EnforcementUsageError(
      `${option} takes one of ${KNOWLEDGE_RULE_ENFORCEMENT_POINTS.join(", ")}, not ${value}.`,
    );
  return value as KnowledgeRuleEnforcementPointKind;
}

/** `--point ci=pnpm ade:check` names the point and its check; `--point turn_words` only the point. */
export function parseEnforcementPoint(value: string): KnowledgeRuleEnforcementPoint {
  const at = value.indexOf("=");
  return at < 0
    ? { point: pointKind(value, "--point"), check: "" }
    : { point: pointKind(value.slice(0, at), "--point"), check: value.slice(at + 1).trim() };
}

/**
 * Who the profile is recorded as. With evidence it is Lervo's; without, only a person at an
 * interactive terminal who answers `yes` records it as the owner's own decision.
 */
async function enforcementDecider(
  ruleId: string,
  evidence: readonly string[],
  confirm: TerminalConfirmation,
): Promise<KnowledgeRuleRestorer> {
  if (evidence.length > 0) return { by: "lervo", evidenceRefs: evidence };
  const answer = await confirm(
    `Record where owner rule ${ruleId} is enforced, as your own decision? Type yes to confirm: `,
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
    const unenforced = knowledgeRuleUnenforced(enforcement);
    lines.push(
      `${rule.ruleId}  ${rule.title}${unenforced === null ? "" : `  [owner_rule_unenforced: ${unenforced}]`}`,
    );
    if (enforcement === null)
      lines.push("  not decided for its current text; the turn judge reads it at every Stop");
    else for (const line of knowledgeRuleEnforcementLines(enforcement)) lines.push(`  ${line}`);
  }
  if (lines.length === 0) lines.push("No owner rule is in force.");
  if (reported.unreadable.length > 0)
    lines.push(`Not readable, so not shown: ${reported.unreadable.join(", ")}`);
  return `${lines.join("\n")}\n`;
}

async function runEnforcementSet(
  ruleId: string | undefined,
  values: {
    point?: string[];
    "no-mechanism"?: string[];
    none?: string;
    evidence?: string[];
    root?: string;
    json?: boolean;
  },
  io: CliIo,
  confirm: TerminalConfirmation,
): Promise<number> {
  if (ruleId === undefined)
    throw new EnforcementUsageError("Name the rule: enforcement set <rule-id>.");
  const points = (values.point ?? []).map(parseEnforcementPoint);
  const noMechanism = (values["no-mechanism"] ?? []).map((value) =>
    pointKind(value, "--no-mechanism"),
  );
  if (values.none !== undefined && !REASONS.has(values.none))
    throw new EnforcementUsageError(
      `--none takes one of ${KNOWLEDGE_RULE_UNENFORCED_REASONS.join(", ")}.`,
    );
  if ((points.length === 0) === (values.none === undefined))
    throw new EnforcementUsageError(
      "Give the rule's points with --point, or its reason with --none.",
    );
  const decider = await enforcementDecider(ruleId, values.evidence ?? [], confirm);
  const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const stored = await recordKnowledgeRuleEnforcement(storage, {
      ruleId,
      points,
      none: (values.none ?? null) as KnowledgeRuleUnenforcedReason | null,
      noMechanism,
      decider,
    });
    io.stdout(
      values.json === true
        ? `${JSON.stringify({ ruleId, stored: stored !== null, ...(stored ?? {}) }, null, 2)}\n`
        : stored === null
          ? `Rule ${ruleId} already has this enforcement profile; nothing was stored.\n`
          : `Stored where rule ${ruleId} is enforced at knowledge version ${stored.version}: ${knowledgeRuleEnforcementLines(stored.enforcement).join(" · ")}.\n`,
    );
    return 0;
  } finally {
    await storage.close();
  }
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
    if (error instanceof EnforcementUsageError && !json)
      io.stderr(`${error.message}\n${knowledgeRuleEnforcementUsage}\n`);
    else writeCommandError(io, error, { json });
    return 1;
  }
}

const countLine = (row: OwnerRuleDayReport["rules"][number]) => {
  const count = row.turnJudge;
  return `given ${count.given} · kept ${count.kept} · violated ${count.violated} · cleared ${count.cleared} · not judgeable ${count.not_judgeable} · unchecked ${count.unchecked}`;
};

export function formatOwnerRuleDayReport(report: OwnerRuleDayReport): string {
  const { turns } = report;
  const lines = [
    `Owner rules on ${report.day} (UTC), read at ${report.readAt}: ${turns.judged} turns judged, ${turns.unchecked} unchecked, ${turns.unjudged} unjudged, ${turns.pending} pending.`,
  ];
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
      const refused = typeof point.refused === "number" ? `refused ${point.refused} · ` : "";
      lines.push(`  ${name}: ${point.counted ? countLine(row) : `${refused}${point.note}`}`);
    }
    for (const point of row.noMechanism) lines.push(`  ${point}: no_mechanism`);
    if (!row.points.some((point) => point.counted) && row.turnJudge.given > 0)
      lines.push(`  turn judge: ${countLine(row)}`);
  }
  if (report.unreadable.length > 0)
    lines.push(`Not readable, so not shown: ${report.unreadable.join(", ")}`);
  const results = report.pointResults;
  if (results?.status === "unreadable")
    lines.push("The day's tool_call refusals could not be read, so none is counted.");
  else if (results !== undefined && results.skipped > 0)
    lines.push(
      `The day's tool_call refusal record had ${results.skipped} lines that did not read, not counted.`,
    );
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
  return `${lines.join("\n")}\n`;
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
    const day = ownerRuleReportDay(values.day, now);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    // The judgment record keeps a week; an older day is only in the report the resident wrote.
    const kept = Date.parse(`${day}T00:00:00.000Z`) >= now.getTime() - TURN_JUDGMENT_RETENTION_MS;
    const report = kept
      ? ownerRuleDayReport({
          day,
          entries: await readTurnJudgments(roots.evidenceRoot, now),
          ...(await readReportedRules(roots.evidenceRoot)),
          pointResults: await readOwnerRulePointResults(roots.evidenceRoot, day),
          now,
        })
      : await readOwnerRuleDayReport(roots.evidenceRoot, day);
    if (report === null)
      throw new Error(
        `The judgment record keeps ${TURN_JUDGMENT_RETENTION_MS / DAY_MS} days and the daily reports ${OWNER_RULE_REPORT_RETENTION_DAYS}, and no report is kept for ${day}.`,
      );
    io.stdout(json ? `${JSON.stringify(report, null, 2)}\n` : formatOwnerRuleDayReport(report));
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}
