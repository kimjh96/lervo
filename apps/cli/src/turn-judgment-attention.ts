// ADR-0738, "The attention report": one `owner_rule_violated` item per agent and rule while the
// last day holds a confirmed violation, and `rule_compliance_unchecked` while turns wait for a
// judgment, went unjudged, could not be recorded, or were sent back and their correction went
// unjudged. Both are observed and non-blocking. ADR-0757: `turn_judgments_unreadable` asks the
// owner to repair or move aside a record that exists and cannot be read. ADR-0770: a rule that
// fixes the conversation language is counted and never sent back.
import type {
  OwnerRuleRepeatedAttentionItemV1,
  OwnerRuleViolatedAttentionItemV1,
  RuleComplianceUncheckedAttentionItemV1,
  TurnJudgmentsUnreadableAttentionItemV1,
  UncheckedCorrectionV1,
} from "@lervo/application-contract";
import {
  ownerRuleJudgmentErrorText,
  TURN_PROMISE_REQUIREMENT_ID,
} from "@lervo/repository-knowledge";
import {
  readTurnJudgmentRecord,
  readUnrecordedTurnJudgments,
  TURN_JUDGMENT_RECORD_PATH,
  turnAwaitsResident,
  turnJudgmentUnjudgedAt,
  type TurnJudgmentEntry,
  type TurnJudgmentRecordUnreadableReason,
  type TurnJudgmentSession,
} from "@lervo/repository-knowledge-runtime";

import { storeRecordedAuthority } from "./knowledge-host-authority.js";
import { ownerRuleRepeatedItems, ownerRuleRepeatedStep } from "./owner-rule-repeat-attention.js";
import { settledReads } from "./settled-reads.js";
import { correctedRule, heldCorrection, uncheckedCorrections } from "./turn-judgment-correction.js";
import { judgedTurnPlace } from "./turn-judgment-quote.js";
import { countedOnlyRuleIds } from "./turn-judgment-rules.js";

export type OwnerRuleTurnAttentionItem =
  | OwnerRuleViolatedAttentionItemV1
  | RuleComplianceUncheckedAttentionItemV1
  | OwnerRuleRepeatedAttentionItemV1
  | TurnJudgmentsUnreadableAttentionItemV1;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BASE = {
  schemaVersion: 1,
  state: "observed",
  actionOwner: "agent",
  requiresUserAction: false,
  blocking: false,
} as const;

const withinDay = (at: string, now: Date) => now.getTime() - Date.parse(at) <= DAY_MS;
/** How many turns sent back for want of a judgment of their correction the item names. */
const MAXIMUM_NAMED_CORRECTIONS = 16;

/** What the item tells its agent; a promise with no record is Lervo's requirement (ADR-0747). */
function violatedInstruction(
  who: string,
  group: {
    agentId: string | null;
    ruleId: string;
    quote: string;
    session: TurnJudgmentSession | null;
  },
  count: number,
  counts: boolean,
): string {
  const times = `${count} time${count === 1 ? "" : "s"} in the last day, as turn judgments and their independent checks confirmed; the newest (${judgedTurnPlace(group.session)}): "${group.quote}". ${ownerRuleJudgmentErrorText(group.ruleId)}`;
  const judgments = `\`lervo knowledge rules violations${group.agentId === null ? "" : ` --agent ${group.agentId}`}\``;
  if (group.ruleId === TURN_PROMISE_REQUIREMENT_ID)
    return `${who} ended a turn promising work no open work record covered ${times} Give each promise a record with \`lervo work assign\`, and read the judgments with ${judgments}.`;
  const counted = counts
    ? " Its breaks are counted and never held, since each message was already shown; keep the rule in the turns ahead."
    : "";
  return `${who} broke owner rule ${group.ruleId} ${times}${counted} Read the rule with \`lervo knowledge rules show ${group.ruleId}\` and the judgments with ${judgments}.`;
}

/**
 * `owner_rule_violated` per agent and rule with a confirmed violation in the last day. A rule of
 * `countedRules` is never sent back, even on an entry held for another rule.
 */
export function ownerRuleViolatedItems(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
  countedRules: readonly string[] = [],
): OwnerRuleViolatedAttentionItemV1[] {
  const counted = new Set(countedRules);
  const groups = new Map<
    string,
    {
      agentId: string | null;
      ruleId: string;
      at: string[];
      quote: string;
      session: TurnJudgmentSession | null;
      sentBack: number;
      putRight: number;
      correctionUnchecked: number;
    }
  >();
  const unjudgedCorrections = uncheckedCorrections(entries, now);
  const byTurn = new Map(entries.map((entry) => [entry.turnKey, entry]));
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
        session: null,
        sentBack: 0,
        putRight: 0,
        correctionUnchecked: 0,
      };
      const ofRule = found.filter((violation) => violation.ruleId === ruleId);
      for (let count = 0; count < ofRule.length; count += 1) group.at.push(entry.at);
      // Entries read oldest first, so the last one written is the newest.
      group.quote = ofRule.at(-1)!.quote;
      group.session = entry.session ?? null;
      if (
        !counted.has(ruleId) &&
        entry.held === true &&
        entry.violations.some((violation) => violation.ruleId === ruleId)
      ) {
        group.sentBack += 1;
        if (correctedRule(heldCorrection(entry, byTurn), ruleId)) group.putRight += 1;
        else if (unjudgedCorrections.has(entry)) group.correctionUnchecked += 1;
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
        correctionUnchecked: group.correctionUnchecked,
        ...(counted.has(group.ruleId) ? { counted: true as const } : {}),
        instruction: violatedInstruction(who, group, times.length, counted.has(group.ruleId)),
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
  const corrections: UncheckedCorrectionV1[] = [...uncheckedCorrections(entries, now)]
    .filter(([entry]) => withinDay(entry.at, now))
    .map(([entry, reason]) => ({
      at: entry.at,
      agentId: entry.agentId,
      ruleIds: [...new Set(entry.violations.map((violation) => violation.ruleId))].sort(),
      reason,
    }))
    .sort((left, right) => right.at.localeCompare(left.at));
  if (unchecked.length + unjudged.length + recent.length + corrections.length === 0) return [];
  const reasons: Record<string, number> = {};
  for (const entry of unchecked) {
    const reason = entry.reason ?? "unknown";
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  const oldestAt = [...unchecked, ...unjudged, ...recent, ...corrections]
    .map((item) => item.at)
    .sort()[0]!;
  // A turn past its resident attempts waits for no judgment, only to read as `unjudged`.
  const oldestUncheckedAt =
    unchecked
      .filter(turnAwaitsResident)
      .map((entry) => entry.at)
      .sort()[0] ?? null;
  const waited =
    oldestUncheckedAt === null
      ? ""
      : ` The oldest turn the knowledge resident still has to judge ended ${Math.floor((now.getTime() - Date.parse(oldestUncheckedAt)) / HOUR_MS)} h ago.`;
  const named = corrections.slice(0, MAXIMUM_NAMED_CORRECTIONS);
  const correctionText =
    corrections.length === 0
      ? ""
      : ` ${corrections.length} turn${corrections.length === 1 ? " was" : "s were"} sent back and no judgment reached the correction (${named
          .map(
            (correction) =>
              `${correction.agentId ?? "no agent"} at ${correction.at} for ${correction.ruleIds.join(", ")}: ${correction.reason}`,
          )
          .join(
            "; ",
          )}${corrections.length > named.length ? "; and older ones" : ""}); none counts as put right.`;
  return [
    {
      ...BASE,
      kind: "rule_compliance_unchecked",
      itemId: "rule_compliance_unchecked",
      unchecked: unchecked.length,
      unjudged: unjudged.length,
      unrecorded: recent.length,
      reasons,
      correctionsUnchecked: corrections.length,
      corrections: named,
      oldestAt,
      oldestUncheckedAt,
      instruction: `${unchecked.length} turn${unchecked.length === 1 ? " is" : "s are"} not yet judged against the owner rules, ${unjudged.length} went unjudged in the last day, and ${recent.length} could not be recorded.${waited} None counts as kept: each session's next Stop and the knowledge resident's next cycles judge the unchecked ones, while turns run too.${correctionText} See \`lervo knowledge rules violations\`.`,
    },
  ];
}

const UNREADABLE_BECAUSE: Record<TurnJudgmentRecordUnreadableReason, string> = {
  file: "it cannot be opened as a regular file of at most 16 MiB",
  json: "it is not JSON",
  shape: "it is not a schema 1 judgment record",
  entry: "an entry in it is not a judgment this CLI reads, such as one a newer CLI wrote",
};

/**
 * A record whose shape or entries this CLI does not read is also what a newer CLI writes, so the
 * owner upgrades first: moving it aside would drop the newer judgments (ADR-0757).
 */
/** Installs the newest release once and upgrades every registered repository (ADR-0575). */
export const TURN_JUDGMENTS_UPGRADE_COMMAND = "lervo host upgrade --follow --apply --once";

const UPGRADE_FIRST = `upgrade Lervo on this host (\`${TURN_JUDGMENTS_UPGRADE_COMMAND}\`) and restart each resident the attention report names as \`cli_resident_stale\`; repair it only if the current CLI still cannot read it, and do not move it aside, which drops the newer judgments`;

function upgradeFirst(reason: TurnJudgmentRecordUnreadableReason): boolean {
  return reason === "shape" || reason === "entry";
}

/** The command that lets this CLI read a record a newer one wrote; null when it needs a repair. */
export function turnJudgmentsUpgradeCommand(
  reason: TurnJudgmentRecordUnreadableReason,
): string | null {
  return upgradeFirst(reason) ? TURN_JUDGMENTS_UPGRADE_COMMAND : null;
}

/** ADR-0757: the owner's item for a record that exists and cannot be read. */
export function turnJudgmentsUnreadableItem(
  reason: TurnJudgmentRecordUnreadableReason,
): TurnJudgmentsUnreadableAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "turn_judgments_unreadable",
    itemId: "turn_judgments_unreadable",
    state: "action_required",
    path: TURN_JUDGMENT_RECORD_PATH,
    reason,
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
    instruction: upgradeFirst(reason)
      ? `The turn judgment record ${TURN_JUDGMENT_RECORD_PATH} exists but cannot be read: ${UNREADABLE_BECAUSE[reason]}. A newer CLI writes such a record, so ${UPGRADE_FIRST}. Lervo writes nothing over it, so no turn is judged or recorded until it reads; each Stop meanwhile counts as unrecorded.`
      : `The turn judgment record ${TURN_JUDGMENT_RECORD_PATH} exists but cannot be read: ${UNREADABLE_BECAUSE[reason]}. Lervo writes nothing over it, so no turn is judged or recorded until you repair it or move it aside; each Stop meanwhile counts as unrecorded.`,
  };
}

/**
 * Every turn item for the repository, ADR-0744's repeats too. A record that exists and cannot be
 * read yields the owner's item and the unrecorded turns, never the items of an empty record.
 */
export async function readOwnerRuleTurnAttention(
  repositoryRoot: string,
  now: Date,
): Promise<OwnerRuleTurnAttentionItem[]> {
  const [record, unrecorded, authority, countedRules] = await settledReads([
    readTurnJudgmentRecord(repositoryRoot, now),
    readUnrecordedTurnJudgments(repositoryRoot, now, DAY_MS),
    // The ledger the third step's cycle reads, so the report never promises a raise it does not
    // make, as on a fresh clone whose policy names the store before this host created one.
    storeRecordedAuthority(repositoryRoot).catch(() => null),
    // Unreadable rules count none, so every rule reads as one a hold sends back, as before.
    countedOnlyRuleIds({ evidenceRoot: repositoryRoot, executionRoot: repositoryRoot, now }),
  ]);
  if (record.status === "unreadable")
    return [
      turnJudgmentsUnreadableItem(record.reason),
      ...ruleComplianceUncheckedItems([], unrecorded, now),
    ];
  return [
    ...ownerRuleViolatedItems(record.entries, now, countedRules ?? []),
    ...ruleComplianceUncheckedItems(record.entries, unrecorded, now),
    ...ownerRuleRepeatedItems(record.entries, now, authority),
  ];
}

/**
 * Who acts on an item: the agent, the owner reading a repeat, or the owner repairing a record
 * Lervo could not read (ADR-0757); nothing else waits on the owner.
 */
export function ownerRuleTurnStep(item: OwnerRuleTurnAttentionItem) {
  if (item.kind === "owner_rule_repeated")
    return { consequence: null, ...ownerRuleRepeatedStep(item) };
  if (item.kind === "turn_judgments_unreadable")
    return {
      actor: "owner",
      consequence: "owner_host_file",
      waitingSince: null,
      recommendation: upgradeFirst(item.reason)
        ? `For ${item.path}, ${UPGRADE_FIRST}`
        : `Repair ${item.path} or move it aside; Lervo starts a new record when it is gone`,
      inspectCommand: "lervo application attention --json",
    };
  return item.kind === "owner_rule_violated"
    ? {
        actor: "working agent",
        consequence: null,
        waitingSince: null,
        recommendation:
          item.counted === true
            ? `Keep owner rule ${item.ruleId} in the turns ahead; its breaks are counted, never held`
            : `Keep owner rule ${item.ruleId} in the turns ahead; the next violation is held at its Stop`,
        inspectCommand: `lervo knowledge rules violations${item.agentId === null ? "" : ` --agent ${item.agentId}`}`,
      }
    : {
        actor: "working agent",
        consequence: null,
        waitingSince: null,
        recommendation:
          "None: the next Stop of each session and the resident's next cycles judge them",
        inspectCommand: "lervo knowledge rules violations",
      };
}
