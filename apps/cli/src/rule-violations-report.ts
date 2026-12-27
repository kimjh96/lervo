// What `lervo knowledge rules violations` reports (ADR-0738, "The audit view"): the turn judgments
// this host kept, per rule and per confirmed violation. A rule that is never judgeable shows as one
// that reviews must keep; unchecked turns are counted, never kept, and a turn sent back whose
// correction no judgment reached is named with the reason, as is one another check held whose later
// words none reached (ADR-1016). A break of the conversation language is counted and never awaits a
// hold (ADR-0770); each break of any owner rule sent back to its session at a tool call is listed
// with what followed (ADR-0854). Each break shows how its rule had reached the session before the
// act (ADR-0853), and the report says how often confirmed breaks proved wrong when read again
// (ADR-0924).
import {
  instructionBrokenByMessage,
  OWNER_RULE_JUDGMENT_ERROR_SAMPLE,
  OWNER_RULE_JUDGMENT_ERROR_TEXT,
  type OwnerRuleJudgmentErrorSample,
} from "@lervo/repository-knowledge";
import {
  correctedRule,
  heldCorrection,
  uncheckedCorrections,
  uncheckedLaterWords,
  type TurnJudgmentEntry,
  type UncheckedCorrectionReason,
  type RuleDeliveryCounts,
  type RuleReach,
  type TurnJudgmentViolation,
} from "@lervo/repository-knowledge-runtime";
import { ruleDeliveryCountLines } from "./knowledge-rule-delivery-lines.js";
import { type OwnerRuleStanding } from "./ended-owner-rules.js";
import { type RuleBreakReach } from "./rule-break-reach.js";
import { formatSendBackSummary, type SendBackSummary } from "./rule-send-back-report.js";
import { UNHELD_WITHIN_MS } from "./turn-judgment-hold.js";
import { RULE_VIOLATIONS_TEXT, turnAgentName } from "./turn-judgment-wording.js";
import { formatWrittenBreakSummary, type WrittenBreakSummary } from "./written-break-report.js";

const RESULTS = ["kept", "violated", "cleared", "not_judgeable", "unchecked"] as const;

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
  /** What a sample of confirmations read again held (ADR-0924); no rule has a rate of its own. */
  judgmentErrorSample: OwnerRuleJudgmentErrorSample;
  violations: {
    at: string;
    agentId: string | null;
    ruleId: string;
    kind: TurnJudgmentViolation["kind"];
    index: number;
    quote: string;
    /** `first_stop` for what the first `Stop` judged; `after_hold` for what the turn wrote after. */
    found: "first_stop" | "after_hold";
    /** Whether a hold named this violation; one whose rule is counted never is (ADR-0770). */
    held: boolean;
    /** Its rule is counted and never held, so no hold awaits it (ADR-0770). */
    counted: boolean;
    /**
     * Whether the owner has ended its rule since, so nothing holds it (ADR-0955); null when the
     * rules' state could not be read.
     */
    ruleEnded: boolean | null;
    /**
     * Not held, counted only by no rule, its rule not known to have ended, and no later turn of the
     * session began since the entry was last written, so the session's next first `Stop` holds it
     * (ADR-0753); false once one began or the entry is a day old.
     */
    holdAwaited: boolean;
    /** Whether the turn, held for this rule, was judged after and found to keep it. */
    putRight: boolean | null;
    /** Why no judgment reached the held turn's correction; null when one did or it was not held. */
    correctionUnchecked: UncheckedCorrectionReason | null;
    /** How its rule had reached the session before the act (ADR-0853); absent where no one read it. */
    reach?: RuleReach;
  }[];
  /** Turns another check held, whose words after it no judgment reached, with why (ADR-1016). */
  laterWordsUnchecked: { at: string; agentId: string | null; reason: string }[];
  /**
   * The period's tool call deliveries by what their calls do (ADR-0853); null when the store could
   * not be read, absent where no one read it.
   */
  deliveries?: RuleDeliveryCounts | null;
  /**
   * The breaks sent back to the sessions at tool calls; null with `--agent`, as records are per
   * session; absent where no one read them.
   */
  sendBacks?: SendBackSummary | null;
  /**
   * The breaks found in the text the agents committed (ADR-0968); null with `--agent`, as records
   * are per checkout; absent where no one read them.
   */
  writtenBreaks?: WrittenBreakSummary | null;
}

export function ruleViolationsReport(input: {
  entries: readonly TurnJudgmentEntry[];
  unrecorded: number;
  since: Date;
  agentId: string | null;
  now: Date;
  countedRules: readonly string[] | null;
  sendBacks?: SendBackSummary | null;
  writtenBreaks?: WrittenBreakSummary | null;
  reach?: RuleBreakReach;
  standing: (ruleId: string) => OwnerRuleStanding;
}): RuleViolationsReport {
  const endedOf = (ruleId: string): boolean | null => {
    const standing = input.standing(ruleId);
    return standing === "unknown" ? null : standing === "ended";
  };
  const reachOf = (violation: TurnJudgmentViolation) =>
    input.reach === undefined ? {} : { reach: input.reach.of(violation) };
  const counted = new Set(input.countedRules ?? []);
  // Words already shown are never held, whichever rule a hold of the same turn named (ADR-0770),
  // and so for a message that broke the agent's own instruction (ADR-0852).
  const neverHeld = (violation: TurnJudgmentViolation) =>
    counted.has(violation.ruleId) || instructionBrokenByMessage(violation);
  const holdNamed = (violation: TurnJudgmentViolation, heldFor: readonly string[] | undefined) =>
    !instructionBrokenByMessage(violation) &&
    (heldFor?.includes(violation.ruleId) ?? !counted.has(violation.ruleId));
  // A later turn of the session tells whether a held turn's second `Stop` passed, so it reads
  // every agent's and every time's entries.
  const unjudgedCorrections = uncheckedCorrections(input.entries, input.now);
  const laterWords = uncheckedLaterWords(input.entries, unjudgedCorrections);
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
      const isCounted = neverHeld(violation);
      // The entry says which rules its hold named (ADR-0945); one written before does not.
      const held = entry.held === true && holdNamed(violation, entry.heldFor);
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
        ruleEnded: endedOf(violation.ruleId),
        holdAwaited:
          entry.held !== true && !isCounted && endedOf(violation.ruleId) !== true && awaited(entry),
        putRight:
          !held || correction?.status !== "judged"
            ? null
            : correctedRule(correction, violation.ruleId),
        correctionUnchecked: held ? (unjudgedCorrections.get(entry) ?? null) : null,
        ...reachOf(violation),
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
        held: afterHold!.heldBy !== undefined && holdNamed(violation, afterHold!.heldFor),
        counted: neverHeld(violation),
        ruleEnded: endedOf(violation.ruleId),
        holdAwaited:
          afterHold!.heldBy === undefined &&
          !neverHeld(violation) &&
          endedOf(violation.ruleId) !== true &&
          awaited(entry),
        putRight: null,
        correctionUnchecked: null,
        ...reachOf(violation),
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
    judgmentErrorSample: OWNER_RULE_JUDGMENT_ERROR_SAMPLE,
    violations,
    laterWordsUnchecked: entries.flatMap((entry) => {
      const reason = laterWords.get(entry);
      return reason === undefined ? [] : [{ at: entry.at, agentId: entry.agentId, reason }];
    }),
    ...(input.reach === undefined ? {} : { deliveries: input.reach.deliveries }),
    ...(input.sendBacks === undefined ? {} : { sendBacks: input.sendBacks }),
    ...(input.writtenBreaks === undefined ? {} : { writtenBreaks: input.writtenBreaks }),
  };
}

/** How the broken rule had reached the session before the act. */
function reachText({ lastForm, heldInFull }: RuleReach): string {
  const held =
    heldInFull === null
      ? "whether it was held in full is unknown"
      : heldInFull
        ? "held in full"
        : "not held in full";
  return `rule last arrived as ${lastForm}, ${held}`;
}

/** Whether a hold named the violation or still may, and what came of it. */
function violationOutcome(item: RuleViolationsReport["violations"][number]): string {
  const after = item.found === "after_hold" ? "after the turn was held; " : "";
  if (item.held) {
    if (item.found === "after_hold") return `${after}held at a later turn`;
    if (item.putRight !== null) return item.putRight ? "held, put right" : "held, not put right";
    return item.correctionUnchecked === null
      ? "held"
      : `held, correction not judged: ${item.correctionUnchecked}`;
  }
  if (item.counted) return `${after}counted, not held`;
  if (item.ruleEnded === true) return `${after}not held: its rule has ended`;
  const unread = item.ruleEnded === null ? "; whether its rule ended is unknown" : "";
  return `${after}${item.holdAwaited ? "not held yet" : "not held"}${unread}`;
}

export function formatRuleViolations(report: RuleViolationsReport): string {
  const { turns } = report;
  const lines = [
    `Turn judgments since ${report.since}${report.agentId === null ? "" : ` for ${report.agentId}`}: ${turns.judged} judged, ${turns.unchecked} unchecked, ${turns.unjudged} unjudged, ${turns.pending} pending, ${turns.unrecorded} not recorded.`,
  ];
  if (report.countedRules === null) lines.push(RULE_VIOLATIONS_TEXT.rulesUnreadable);
  if (
    report.violations.length +
      (report.sendBacks?.sendBacks.length ?? 0) +
      (report.writtenBreaks?.breaks.length ?? 0) >
    0
  )
    lines.push(OWNER_RULE_JUDGMENT_ERROR_TEXT);
  const rules = Object.entries(report.rules);
  if (rules.length > 0) {
    lines.push(RULE_VIOLATIONS_TEXT.perRule);
    for (const [ruleId, counts] of rules)
      lines.push(`  ${ruleId}  ${RESULTS.map((result) => counts[result]).join(" · ")}`);
  }
  if (report.violations.length === 0) lines.push(RULE_VIOLATIONS_TEXT.noViolations);
  else {
    lines.push(RULE_VIOLATIONS_TEXT.violations);
    for (const item of report.violations) {
      const what = `${item.kind} ${item.index + 1}`;
      const outcome = violationOutcome(item);
      lines.push(
        `  ${item.at} ${turnAgentName(item.agentId)} ${item.ruleId} ${what}: "${item.quote}" (${outcome}${item.reach === undefined ? "" : `; ${reachText(item.reach)}`})`,
      );
    }
  }
  if (report.laterWordsUnchecked.length > 0)
    lines.push(
      RULE_VIOLATIONS_TEXT.laterWordsUnchecked,
      ...report.laterWordsUnchecked.map(
        (turn) => `  ${turn.at} ${turnAgentName(turn.agentId)}: ${turn.reason}`,
      ),
    );
  if (report.deliveries === null) lines.push(RULE_VIOLATIONS_TEXT.deliveriesUnreadable);
  else if (report.deliveries !== undefined)
    lines.push(
      RULE_VIOLATIONS_TEXT.deliveries,
      ...ruleDeliveryCountLines(report.deliveries).map((line) => `  ${line}`),
    );
  if (report.sendBacks !== undefined) lines.push(...formatSendBackSummary(report.sendBacks));
  if (report.writtenBreaks !== undefined)
    lines.push(...formatWrittenBreakSummary(report.writtenBreaks));
  return `${lines.join("\n")}\n`;
}
