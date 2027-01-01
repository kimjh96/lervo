// ADR-0738, "The attention report": one `owner_rule_violated` item per agent and rule while the
// last day holds a break of it, observed and non-blocking. ADR-0945: the item counts what both
// paths sent back, a held `Stop` and a denied tool call (ADR-0854), and what followed. ADR-0770: a
// rule that fixes the conversation language never holds a turn, and is sent back at a tool call.
import type { OwnerRuleViolatedAttentionItemV1 } from "@lervo/application-contract";
import { inOneOrder } from "@lervo/name-order-contract";
import { OWNER_RULE_JUDGMENT_ERROR_TEXT, turnSubjectSource } from "@lervo/repository-knowledge";
import {
  brokenAgainRule,
  heldCorrection,
  ruleSendBackCounts,
  uncheckedCorrections,
  type RuleSendBackRow,
  type SendBackRead,
  type TurnJudgmentEntry,
  type TurnJudgmentSession,
} from "@lervo/repository-knowledge-runtime";

import { judgedTurnPlace } from "./turn-judgment-quote.js";
import { subjectBroken, subjectReadCommand } from "./turn-subject-words.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** One agent's confirmed violations of one rule in the last day's turn judgments. */
interface JudgedViolations {
  agentId: string | null;
  ruleId: string;
  at: string[];
  quote: string;
  session: TurnJudgmentSession | null;
  correctionUnchecked: number;
}

const groupKey = (agentId: string | null, ruleId: string) => `${agentId ?? ""}\0${ruleId}`;

function judgedViolations(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
): Map<string, JudgedViolations> {
  const groups = new Map<string, JudgedViolations>();
  const unjudgedCorrections = uncheckedCorrections(entries, now);
  const byTurn = new Map(entries.map((entry) => [entry.turnKey, entry]));
  for (const entry of entries) {
    if (now.getTime() - Date.parse(entry.at) > DAY_MS) continue;
    // An earlier turn's after-hold violations are the holding turn's, counted on its entry.
    const found = [
      ...entry.violations,
      ...(entry.heldBy === undefined ? (entry.afterHold?.violations ?? []) : []),
    ];
    for (const ruleId of new Set(found.map((violation) => violation.ruleId))) {
      const key = groupKey(entry.agentId, ruleId);
      const group = groups.get(key) ?? {
        agentId: entry.agentId,
        ruleId,
        at: [],
        quote: "",
        session: null,
        correctionUnchecked: 0,
      };
      const ofRule = found.filter((violation) => violation.ruleId === ruleId);
      for (let count = 0; count < ofRule.length; count += 1) group.at.push(entry.at);
      // Entries read oldest first, so the last one written is the newest.
      group.quote = ofRule.at(-1)!.quote;
      group.session = entry.session ?? null;
      // A break confirmed after the hold is `brokenAgain`, though the judgment did not finish.
      if (
        entry.heldFor?.includes(ruleId) === true &&
        unjudgedCorrections.has(entry) &&
        !brokenAgainRule(heldCorrection(entry, byTurn), ruleId)
      )
        group.correctionUnchecked += 1;
      groups.set(key, group);
    }
  }
  return groups;
}

/** When a break of the subject goes back to its agent; empty for a rule a hold sends back. */
function sentBackWhen(source: "owner_rule" | "agent_instruction", counted: boolean): string {
  if (source === "agent_instruction")
    return " A message that broke it goes back at the session's next tool call; an action or a work record holds its turn. Keep the instruction in the turns ahead.";
  return counted
    ? " Its breaks never hold a turn, since each message was already shown; they go back at the session's next tool call. Keep the rule in the turns ahead."
    : "";
}

const timesText = (count: number) => `${count} time${count === 1 ? "" : "s"} in the last day`;

/** What the item tells its agent; a promise with no record is Lervo's requirement (ADR-0747). */
function violatedInstruction(
  group: { agentId: string | null; ruleId: string },
  judged: JudgedViolations | undefined,
  sent: RuleSendBackRow | undefined,
  counted: boolean,
): string {
  const who = group.agentId ?? "a session no Lervo agent ran";
  // The line check has no independent check, so its breaks are never told as confirmed ones.
  const times =
    judged === undefined
      ? `${timesText(sent!.foundAt.length)}, as the check at a tool call found and no turn judgment confirmed; the newest: "${sent!.newestQuote}".`
      : `${timesText(judged.at.length)}, as turn judgments and their independent checks confirmed; the newest (${judgedTurnPlace(judged.session)}): "${judged.quote}". ${OWNER_RULE_JUDGMENT_ERROR_TEXT}`;
  const judgments = `\`lervo knowledge rules violations${group.agentId === null ? "" : ` --agent ${group.agentId}`}\``;
  const broke = subjectBroken(group.ruleId);
  const { source } = turnSubjectSource(group.ruleId);
  if (source === "lervo_requirement")
    return `${who} ${broke} ${times} Give each promise a record with \`lervo work assign\`, and read the judgments with ${judgments}.`;
  const subject = source === "owner_rule" ? "rule" : "instruction";
  return `${who} ${broke} ${times}${sentBackWhen(source, counted)} Read the ${subject} with \`${subjectReadCommand(group.ruleId)}\` and the judgments with ${judgments}.`;
}

/**
 * `owner_rule_violated` per agent and rule with a break in the last day: a confirmed violation, or
 * one only a send-back at a tool call records. A rule of `countedRules` never holds a turn, even
 * on an entry held for another rule. `sendBacks` is null when its records could not be read, and
 * the counts at the next tool call then show as unknown.
 */
export function ownerRuleViolatedItems(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
  countedRules: readonly string[],
  sendBacks: SendBackRead | null,
): OwnerRuleViolatedAttentionItemV1[] {
  const counted = new Set(countedRules);
  const judged = judgedViolations(entries, now);
  const counts = ruleSendBackCounts(sendBacks ?? { records: [], unreadable: 0 }, entries, {
    from: new Date(now.getTime() - DAY_MS),
  });
  const sent = new Map<string, RuleSendBackRow>();
  const groups = new Map<string, { agentId: string | null; ruleId: string }>(judged);
  for (const row of counts.rows) {
    // `rule_compliance_unchecked` counts the send-backs whose agent no turn entry names.
    if (row.agent.status === "unknown") continue;
    const key = groupKey(row.agent.agentId, row.ruleId);
    sent.set(key, row);
    if (!groups.has(key)) groups.set(key, { agentId: row.agent.agentId, ruleId: row.ruleId });
  }
  return [...groups]
    .sort(
      ([, left], [, right]) =>
        inOneOrder(left.agentId ?? "", right.agentId ?? "") ||
        inOneOrder(left.ruleId, right.ruleId),
    )
    .map(([key, group]) => {
      const violations = judged.get(key);
      const row = sent.get(key);
      const times = [...(violations?.at ?? row!.foundAt)].sort();
      const { held, nextCall } = row ?? NOTHING_SENT_BACK;
      return {
        schemaVersion: 1,
        kind: "owner_rule_violated",
        itemId: `owner_rule_violated:${group.agentId ?? "none"}:${group.ruleId}`,
        state: "observed",
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
        agentId: group.agentId,
        ruleId: group.ruleId,
        count: violations?.at.length ?? 0,
        firstAt: times[0]!,
        newestAt: times.at(-1)!,
        newestQuote: violations?.quote ?? row!.newestQuote!,
        sentBack: held.sentBack + nextCall.sentBack,
        putRight: held.putRight + nextCall.putRight,
        brokenAgain: held.brokenAgain + nextCall.brokenAgain,
        notKnown: held.notKnown + nextCall.notKnown,
        // No hold names a counted rule, so an entry that does not say its rules hides none of it.
        heldUnnamed: counted.has(group.ruleId) ? 0 : held.unnamed,
        correctionUnchecked: violations?.correctionUnchecked ?? 0,
        atNextCall: sendBacks === null ? null : nextCall,
        ...(counted.has(group.ruleId) ? { counted: true as const } : {}),
        instruction: violatedInstruction(group, violations, row, counted.has(group.ruleId)),
      };
    });
}

const NOTHING_SENT_BACK: Pick<RuleSendBackRow, "held" | "nextCall"> = {
  held: { sentBack: 0, putRight: 0, brokenAgain: 0, notKnown: 0, unnamed: 0 },
  nextCall: {
    sentBack: 0,
    putRight: 0,
    brokenAgain: 0,
    notKnown: 0,
    undelivered: 0,
    ruleEnded: 0,
    covered: 0,
    foundOnlyByLineCheck: 0,
  },
};
