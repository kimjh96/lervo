// ADR-0738, "The attention report": one `owner_rule_violated` item per agent and rule while the
// last day holds a confirmed violation, and `rule_compliance_unchecked` while turns wait for a
// judgment, went unjudged, or could not be recorded. Both are observed and non-blocking.
import type {
  OwnerRuleViolatedAttentionItemV1,
  RuleComplianceUncheckedAttentionItemV1,
} from "@lervo/application-contract";
import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import {
  readTurnJudgments,
  readUnrecordedTurnJudgments,
  turnJudgmentUnjudgedAt,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";

export type OwnerRuleTurnAttentionItem =
  OwnerRuleViolatedAttentionItemV1 | RuleComplianceUncheckedAttentionItemV1;

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE = {
  schemaVersion: 1,
  state: "observed",
  actionOwner: "agent",
  requiresUserAction: false,
  blocking: false,
} as const;

const withinDay = (at: string, now: Date) => now.getTime() - Date.parse(at) <= DAY_MS;

/** What the item tells its agent; a promise with no record is Lervo's requirement (ADR-0747). */
function violatedInstruction(
  who: string,
  group: { agentId: string | null; ruleId: string; quote: string },
  count: number,
): string {
  const times = `${count} time${count === 1 ? "" : "s"} in the last day, as turn judgments and their independent checks confirmed; the newest: "${group.quote}"`;
  const judgments = `\`lervo knowledge rules violations${group.agentId === null ? "" : ` --agent ${group.agentId}`}\``;
  if (group.ruleId === TURN_PROMISE_REQUIREMENT_ID)
    return `${who} ended a turn promising work no open work record covered ${times}. Give each promise a record with \`lervo work assign\`, and read the judgments with ${judgments}.`;
  return `${who} broke owner rule ${group.ruleId} ${times}. Read the rule with \`lervo knowledge rules show ${group.ruleId}\` and the judgments with ${judgments}.`;
}

/** `owner_rule_violated` per agent and rule with a confirmed violation in the last day. */
export function ownerRuleViolatedItems(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
): OwnerRuleViolatedAttentionItemV1[] {
  const groups = new Map<
    string,
    {
      agentId: string | null;
      ruleId: string;
      at: string[];
      quote: string;
      sentBack: number;
      putRight: number;
    }
  >();
  for (const entry of entries) {
    if (!withinDay(entry.at, now)) continue;
    // An earlier turn's after-hold violations are the holding turn's, counted on its entry.
    const found = [
      ...entry.violations,
      ...(entry.heldBy === undefined ? (entry.afterHold?.violations ?? []) : []),
    ];
    for (const ruleId of new Set(found.map((violation) => violation.ruleId))) {
      const key = `${entry.agentId ?? ""}\0${ruleId}`;
      const group = groups.get(key) ?? {
        agentId: entry.agentId,
        ruleId,
        at: [],
        quote: "",
        sentBack: 0,
        putRight: 0,
      };
      const ofRule = found.filter((violation) => violation.ruleId === ruleId);
      for (let count = 0; count < ofRule.length; count += 1) group.at.push(entry.at);
      // Entries read oldest first, so the last one written is the newest.
      group.quote = ofRule.at(-1)!.quote;
      if (
        entry.held === true &&
        entry.violations.some((violation) => violation.ruleId === ruleId)
      ) {
        group.sentBack += 1;
        if (
          entry.afterHold?.status === "judged" &&
          !entry.afterHold.violations.some((violation) => violation.ruleId === ruleId)
        )
          group.putRight += 1;
      }
      groups.set(key, group);
    }
  }
  return [...groups.values()]
    .sort(
      (left, right) =>
        (left.agentId ?? "").localeCompare(right.agentId ?? "") ||
        left.ruleId.localeCompare(right.ruleId),
    )
    .map((group) => {
      const times = [...group.at].sort();
      const who = group.agentId ?? "a session no Lervo agent ran";
      return {
        ...BASE,
        kind: "owner_rule_violated",
        itemId: `owner_rule_violated:${group.agentId ?? "none"}:${group.ruleId}`,
        agentId: group.agentId,
        ruleId: group.ruleId,
        count: times.length,
        firstAt: times[0]!,
        newestAt: times.at(-1)!,
        newestQuote: group.quote,
        sentBack: group.sentBack,
        putRight: group.putRight,
        instruction: violatedInstruction(who, group, times.length),
      };
    });
}

/** `rule_compliance_unchecked` while any turn waits for its judgment or went without one. */
export function ruleComplianceUncheckedItems(
  entries: readonly TurnJudgmentEntry[],
  unrecorded: readonly { at: string }[],
  now: Date,
): RuleComplianceUncheckedAttentionItemV1[] {
  const unchecked = entries.filter((entry) => entry.status === "unchecked");
  const unjudged = entries.filter(
    (entry) => entry.status === "unjudged" && withinDay(turnJudgmentUnjudgedAt(entry), now),
  );
  const recent = unrecorded.filter((note) => withinDay(note.at, now));
  if (unchecked.length + unjudged.length + recent.length === 0) return [];
  const reasons: Record<string, number> = {};
  for (const entry of unchecked) {
    const reason = entry.reason ?? "unknown";
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  const oldestAt = [...unchecked, ...unjudged, ...recent].map((item) => item.at).sort()[0]!;
  return [
    {
      ...BASE,
      kind: "rule_compliance_unchecked",
      itemId: "rule_compliance_unchecked",
      unchecked: unchecked.length,
      unjudged: unjudged.length,
      unrecorded: recent.length,
      reasons,
      oldestAt,
      instruction: `${unchecked.length} turn${unchecked.length === 1 ? " is" : "s are"} not yet judged against the owner rules, ${unjudged.length} went unjudged in the last day, and ${recent.length} could not be recorded. None counts as kept: each session's next Stop and the knowledge resident's next cycles judge the unchecked ones, while turns run too. See \`lervo knowledge rules violations\`.`,
    },
  ];
}

/** Both items for the repository; a record that cannot be read yields none. */
export async function readOwnerRuleTurnAttention(
  repositoryRoot: string,
  now: Date,
): Promise<OwnerRuleTurnAttentionItem[]> {
  const [entries, unrecorded] = await Promise.all([
    readTurnJudgments(repositoryRoot, now),
    readUnrecordedTurnJudgments(repositoryRoot, now, DAY_MS),
  ]);
  return [
    ...ownerRuleViolatedItems(entries, now),
    ...ruleComplianceUncheckedItems(entries, unrecorded, now),
  ];
}

/** Who acts on an item: the agent; nothing waits on the owner. */
export function ownerRuleTurnStep(item: OwnerRuleTurnAttentionItem) {
  return item.kind === "owner_rule_violated"
    ? {
        actor: "working agent",
        waitingSince: null,
        recommendation: `Keep owner rule ${item.ruleId} in the turns ahead; the next violation is held at its Stop`,
        inspectCommand: `lervo knowledge rules violations${item.agentId === null ? "" : ` --agent ${item.agentId}`}`,
      }
    : {
        actor: "working agent",
        waitingSince: null,
        recommendation:
          "None: the next Stop of each session and the resident's next cycles judge them",
        inspectCommand: "lervo knowledge rules violations",
      };
}
