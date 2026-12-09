// `lervo knowledge rules violations [--agent <agent-id>] [--since <time>]` (ADR-0738, "The audit
// view"): the turn judgments this host kept, per rule and per confirmed violation. A rule that is
// never judgeable shows as one that reviews must keep; unchecked turns are counted, never kept,
// and a turn sent back whose correction no judgment reached is named with the reason. A break of
// the conversation language is counted and never awaits a hold (ADR-0770). A break a line check
// found first says so, with the call denied for it (ADR-0744).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  readTurnJudgments,
  readTurnLineChecks,
  readUnrecordedTurnJudgments,
  TURN_JUDGMENT_RETENTION_MS,
  type TurnJudgmentEntry,
  type TurnLineCheck,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import {
  formatLineCheckCounts,
  formatViolationLineCheck,
  lineCheckCounts,
  violationLineCheck,
  type LineCheckCounts,
  type ViolationLineCheck,
} from "./rule-violations-line-checks.js";
import { settledReads } from "./settled-reads.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import {
  correctedRule,
  heldCorrection,
  type UncheckedCorrectionReason,
  uncheckedCorrections,
} from "./turn-judgment-correction.js";
import { UNHELD_WITHIN_MS } from "./turn-judgment-hold.js";
import { countedOnlyRuleIds } from "./turn-judgment-rules.js";
import type { CliIo } from "./types.js";

const RESULTS = ["kept", "violated", "cleared", "not_judgeable", "unchecked"] as const;

/** An ISO time, or a span back from `now` such as `6h` or `2d`. */
export function violationsSince(value: string | undefined, now: Date): Date {
  if (value === undefined) return new Date(now.getTime() - TURN_JUDGMENT_RETENTION_MS);
  const span = /^(\d+)([hd])$/u.exec(value);
  if (span !== null)
    return new Date(now.getTime() - Number(span[1]) * (span[2] === "h" ? 3_600_000 : 86_400_000));
  const at = Date.parse(value);
  if (!Number.isFinite(at))
    throw new Error("--since takes an ISO time or a span such as 6h or 2d.");
  return new Date(at);
}

export interface RuleViolationsReport {
  schemaVersion: 1;
  since: string;
  agentId: string | null;
  /**
   * The rules whose violations are counted and never held (ADR-0770); null when the rules could
   * not be read, and then no violation is reported as counted.
   */
  countedRules: string[] | null;
  turns: Record<TurnJudgmentEntry["status"], number> & { unrecorded: number };
  rules: Record<string, Record<(typeof RESULTS)[number], number>>;
  /**
   * The line checks of the window (ADR-0744); `unreadable` when their record could not be read,
   * `not_read` when the report was made without it.
   */
  lineChecks: LineCheckCounts | "unreadable" | "not_read";
  violations: {
    at: string;
    agentId: string | null;
    ruleId: string;
    kind: "message" | "action";
    index: number;
    quote: string;
    /** `first_stop` for what the first `Stop` judged; `after_hold` for what the turn wrote after. */
    found: "first_stop" | "after_hold";
    /** Whether a hold named this violation; one whose rule is counted never is (ADR-0770). */
    held: boolean;
    /** Its rule is counted and never held, so no hold awaits it (ADR-0770). */
    counted: boolean;
    /**
     * Not held, counted only by no rule, and no later turn of the session began since the entry was last written, so the
     * session's next first `Stop` holds it (ADR-0753); false once one began or the entry is a day old.
     */
    holdAwaited: boolean;
    /** Whether the turn, held for this rule, was judged after and found to keep it. */
    putRight: boolean | null;
    /** Why no judgment reached the held turn's correction; null when one did or it was not held. */
    correctionUnchecked: UncheckedCorrectionReason | null;
    /** The line check that found it first, and the call denied for it; null when none found it. */
    lineCheck: ViolationLineCheck | null;
  }[];
}

export function ruleViolationsReport(input: {
  entries: readonly TurnJudgmentEntry[];
  unrecorded: number;
  since: Date;
  agentId: string | null;
  now: Date;
  countedRules: readonly string[] | null;
  /** The kept line checks, or `unreadable` when their record could not be read. */
  lineChecks?: readonly TurnLineCheck[] | "unreadable";
}): RuleViolationsReport {
  const counted = new Set(input.countedRules ?? []);
  const lineChecks = input.lineChecks ?? "not_read";
  const foundFirst = (turnKey: string, ruleId: string) =>
    typeof lineChecks === "string" ? null : violationLineCheck(lineChecks, turnKey, ruleId);
  // A later turn of the session tells whether a held turn's second `Stop` passed, so it reads
  // every agent's and every time's entries.
  const unjudgedCorrections = uncheckedCorrections(input.entries, input.now);
  const byTurn = new Map(input.entries.map((entry) => [entry.turnKey, entry]));
  // Each later first `Stop` of the session takes what no hold reached, two at a time, while it is
  // less than a day old (ADR-0753, `unheldTurns`); a later turn that took others leaves it awaited.
  const awaited = (entry: TurnJudgmentEntry) =>
    input.now.getTime() - Date.parse(entry.at) < UNHELD_WITHIN_MS;
  const entries = input.entries.filter(
    (entry) =>
      Date.parse(entry.at) >= input.since.getTime() &&
      (input.agentId === null || entry.agentId === input.agentId),
  );
  const turns = { pending: 0, judged: 0, unchecked: 0, unjudged: 0, unrecorded: input.unrecorded };
  const rules: RuleViolationsReport["rules"] = {};
  const violations: RuleViolationsReport["violations"] = [];
  for (const entry of entries) {
    turns[entry.status] += 1;
    for (const { ruleId, result } of entry.rules) {
      rules[ruleId] ??= { kept: 0, violated: 0, cleared: 0, not_judgeable: 0, unchecked: 0 };
      rules[ruleId][result] += 1;
    }
    const afterHold = entry.afterHold;
    const correction = heldCorrection(entry, byTurn);
    for (const violation of entry.violations) {
      // An entry held for another rule is marked `held`, yet its hold never named a counted
      // break, so that break was neither held nor put right.
      const isCounted = counted.has(violation.ruleId);
      const held = entry.held === true && !isCounted;
      violations.push({
        at: entry.at,
        agentId: entry.agentId,
        ruleId: violation.ruleId,
        kind: violation.kind,
        index: violation.index,
        quote: violation.quote,
        found: "first_stop",
        held,
        counted: isCounted,
        holdAwaited: entry.held !== true && !isCounted && awaited(entry),
        putRight:
          !held || correction?.status !== "judged"
            ? null
            : correctedRule(correction, violation.ruleId),
        correctionUnchecked: held ? (unjudgedCorrections.get(entry) ?? null) : null,
        lineCheck: foundFirst(entry.turnKey, violation.ruleId),
      });
    }
    // An earlier turn's after-hold violations are the holding turn's, listed with its entry.
    for (const violation of entry.heldBy === undefined ? (afterHold?.violations ?? []) : [])
      violations.push({
        at: entry.at,
        agentId: entry.agentId,
        ruleId: violation.ruleId,
        kind: violation.kind,
        index: violation.index,
        quote: violation.quote,
        found: "after_hold",
        held: afterHold!.heldBy !== undefined && !counted.has(violation.ruleId),
        counted: counted.has(violation.ruleId),
        holdAwaited:
          afterHold!.heldBy === undefined && !counted.has(violation.ruleId) && awaited(entry),
        putRight: null,
        correctionUnchecked: null,
        lineCheck: foundFirst(entry.turnKey, violation.ruleId),
      });
  }
  return {
    schemaVersion: 1,
    since: input.since.toISOString(),
    agentId: input.agentId,
    countedRules: input.countedRules === null ? null : [...input.countedRules].sort(),
    turns,
    rules: Object.fromEntries(
      Object.entries(rules).sort(([left], [right]) => (left < right ? -1 : 1)),
    ),
    lineChecks:
      typeof lineChecks === "string"
        ? lineChecks
        : lineCheckCounts(lineChecks, input.since, input.agentId),
    violations,
  };
}

export function formatRuleViolations(report: RuleViolationsReport): string {
  const { turns } = report;
  const lines = [
    `Turn judgments since ${report.since}${report.agentId === null ? "" : ` for ${report.agentId}`}: ${turns.judged} judged, ${turns.unchecked} unchecked, ${turns.unjudged} unjudged, ${turns.pending} pending, ${turns.unrecorded} not recorded.`,
  ];
  if (report.countedRules === null)
    lines.push(
      "The rules could not be read, so no violation is shown as counted only; a language break may show as awaiting a hold that never comes.",
    );
  if (report.lineChecks !== "not_read") lines.push(formatLineCheckCounts(report.lineChecks));
  const rules = Object.entries(report.rules);
  if (rules.length > 0) {
    lines.push("Per rule (kept · violated · cleared · not judgeable · unchecked):");
    for (const [ruleId, counts] of rules)
      lines.push(`  ${ruleId}  ${RESULTS.map((result) => counts[result]).join(" · ")}`);
  }
  if (report.violations.length === 0) lines.push("No confirmed violations.");
  else {
    lines.push("Confirmed violations:");
    for (const item of report.violations) {
      const what =
        item.kind === "message" ? `message ${item.index + 1}` : `action ${item.index + 1}`;
      const outcome =
        item.found === "after_hold"
          ? item.held
            ? "after the turn was held; held at a later turn"
            : item.counted
              ? "after the turn was held; counted, not held"
              : item.holdAwaited
                ? "after the turn was held; not held yet"
                : "after the turn was held; not held"
          : item.held
            ? item.putRight === true
              ? "held, put right"
              : item.putRight === false
                ? "held, not put right"
                : item.correctionUnchecked !== null
                  ? `held, correction not judged: ${item.correctionUnchecked}`
                  : "held"
            : item.counted
              ? "counted, not held"
              : item.holdAwaited
                ? "not held yet"
                : "not held";
      lines.push(
        `  ${item.at} ${item.agentId ?? "(no agent)"} ${item.ruleId} ${what}: "${item.quote}" (${outcome}${formatViolationLineCheck(item.lineCheck)})`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

/** `lervo knowledge rules violations [--agent <agent-id>] [--since <time>] [--root <path>] [--json]`. */
export async function runKnowledgeRuleViolations(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        agent: { type: "string" },
        since: { type: "string" },
        root: { type: "string" },
        json: { type: "boolean" },
      },
    });
    const now = new Date();
    const since = violationsSince(values.since, now);
    // The record is the host's: a linked worktree reads the registered checkout's.
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const [entries, unrecorded, countedRules, lineChecks] = await settledReads([
      readTurnJudgments(roots.evidenceRoot, now),
      readUnrecordedTurnJudgments(roots.evidenceRoot, now, now.getTime() - since.getTime()),
      countedOnlyRuleIds({
        evidenceRoot: roots.evidenceRoot,
        executionRoot: roots.executionRoot,
        now,
      }),
      readTurnLineChecks(roots.evidenceRoot, now),
    ]);
    const agentId = values.agent ?? null;
    const report = ruleViolationsReport({
      entries,
      unrecorded: unrecorded.filter((note) => agentId === null || note.agentId === agentId).length,
      since,
      agentId,
      now,
      countedRules,
      lineChecks: lineChecks.status === "read" ? lineChecks.checks : "unreadable",
    });
    io.stdout(json ? `${JSON.stringify(report, null, 2)}\n` : formatRuleViolations(report));
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}
