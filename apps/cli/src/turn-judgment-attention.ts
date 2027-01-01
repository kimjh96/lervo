// ADR-0738, "The attention report": every turn item. `rule_compliance_unchecked` shows while turns
// wait for a judgment, went unjudged, could not be recorded, or were sent back and their
// correction went unjudged, and while a break sent back at a tool call cannot be counted for an
// agent (ADR-0945). `owner-rule-violated-attention.ts` makes the `owner_rule_violated` items. Both
// are observed and non-blocking. ADR-0757: `turn_judgments_unreadable` asks the owner to repair or
// move aside a record that exists and cannot be read.
import type {
  OwnerRuleRepeatedAttentionItemV1,
  OwnerRuleViolatedAttentionItemV1,
  RuleComplianceUncheckedAttentionItemV1,
  TurnJudgmentsUnreadableAttentionItemV1,
  UncheckedCorrectionV1,
  UncheckedLaterWordsV1,
} from "@lervo/application-contract";
import { inOneOrder } from "@lervo/name-order-contract";
import {
  readSendBackRecords,
  readTurnJudgmentRecord,
  readUnrecordedTurnJudgments,
  ruleSendBackCounts,
  SendBackRecordUnreadableError,
  sentBackRuleIds,
  TURN_JUDGMENT_RECORD_PATH,
  turnAwaitsResident,
  turnJudgmentUnjudgedAt,
  uncheckedCorrections,
  uncheckedLaterWords,
  type SendBackRead,
  type TurnJudgmentEntry,
  type TurnJudgmentRecordUnreadableReason,
} from "@lervo/repository-knowledge-runtime";

import { itemsOfRulesInForce, ownerRuleStandings } from "./ended-owner-rules.js";
import { storeRecordedAuthority } from "./knowledge-host-authority.js";
import { ownerRuleRepeatedItems, ownerRuleRepeatedStep } from "./owner-rule-repeat-attention.js";
import { ownerRuleViolatedItems } from "./owner-rule-violated-attention.js";
import { settledReads } from "./settled-reads.js";
import { countedOnlyRuleIds } from "./turn-judgment-rules.js";
import {
  SEND_BACKS_UNREADABLE,
  sendBackStoreUnusableNext,
  sendBackStoreUnusableText,
  uncheckedTurnsInstruction,
  uncountedSendBacksText,
} from "./turn-judgment-wording.js";
import { subjectName } from "./turn-subject-words.js";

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
const MAXIMUM_NAMED_TURNS = 16;

/** What the last day's send-back records leave out of every agent's count (ADR-0945). */
function uncountedSendBacks(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
  sendBacks: SendBackRead | null,
  unusableStore: string | null,
) {
  const from = new Date(now.getTime() - DAY_MS);
  // The records could not be read: how many went uncounted is unknown, from the day's start.
  if (sendBacks === null)
    return {
      unattributed: null,
      unreadable: null,
      mayBeCut: null,
      oldestAt: [from.toISOString()],
      text:
        unusableStore === null ? SEND_BACKS_UNREADABLE : sendBackStoreUnusableText(unusableStore),
    };
  const { rows, unreadable, mayBeCut } = ruleSendBackCounts(sendBacks, entries, { from });
  const foundAt = rows.flatMap((row) => (row.agent.status === "unknown" ? row.foundAt : []));
  const incomplete = unreadable > 0 || mayBeCut;
  return {
    unattributed: foundAt.length,
    unreadable,
    mayBeCut,
    oldestAt: [...foundAt, ...(incomplete ? [from.toISOString()] : [])],
    text: uncountedSendBacksText({ unattributed: foundAt.length, unreadable, mayBeCut }),
  };
}

/**
 * `rule_compliance_unchecked` while any turn waits for its judgment or went without one, or a
 * send-back is in no agent's count. `sendBacks` is null when its records could not be read, and
 * `unusableStore` then names the database when its damage is why.
 */
export function ruleComplianceUncheckedItems(
  entries: readonly TurnJudgmentEntry[],
  unrecorded: readonly { at: string }[],
  now: Date,
  sendBacks: SendBackRead | null,
  unusableStore: string | null = null,
): RuleComplianceUncheckedAttentionItemV1[] {
  const unchecked = entries.filter((entry) => entry.status === "unchecked");
  const unjudged = entries.filter(
    (entry) => entry.status === "unjudged" && withinDay(turnJudgmentUnjudgedAt(entry), now),
  );
  const recent = unrecorded.filter((note) => withinDay(note.at, now));
  const notCorrected = uncheckedCorrections(entries, now);
  const corrections: UncheckedCorrectionV1[] = [...notCorrected]
    .filter(([entry]) => withinDay(entry.at, now))
    .map(([entry, reason]) => ({
      at: entry.at,
      agentId: entry.agentId,
      ruleIds: sentBackRuleIds(entry, entries),
      reason,
    }))
    .sort((left, right) => inOneOrder(right.at, left.at));
  const laterWords: UncheckedLaterWordsV1[] = [...uncheckedLaterWords(entries, notCorrected)]
    .filter(([entry]) => withinDay(entry.at, now))
    .map(([entry, reason]) => ({ at: entry.at, agentId: entry.agentId, reason }))
    .sort((left, right) => inOneOrder(right.at, left.at));
  const uncounted = uncountedSendBacks(entries, now, sendBacks, unusableStore);
  const times = [...unchecked, ...unjudged, ...recent, ...corrections, ...laterWords].map(
    (item) => item.at,
  );
  if (times.length + uncounted.oldestAt.length === 0) return [];
  const reasons: Record<string, number> = {};
  for (const entry of unchecked) {
    const reason = entry.reason ?? "unknown";
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  const oldestAt = [...times, ...uncounted.oldestAt].sort()[0]!;
  // A turn past its resident attempts waits for no judgment, only to read as `unjudged`.
  const oldestUncheckedAt =
    unchecked
      .filter(turnAwaitsResident)
      .map((entry) => entry.at)
      .sort()[0] ?? null;
  const named = corrections.slice(0, MAXIMUM_NAMED_TURNS);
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
      laterWordsUnchecked: laterWords.length,
      laterWords: laterWords.slice(0, MAXIMUM_NAMED_TURNS),
      sendBacksUnattributed: uncounted.unattributed,
      sendBackRecordsUnreadable: uncounted.unreadable,
      sendBackStoreUnusable: unusableStore,
      sendBacksMayBeCut: uncounted.mayBeCut,
      oldestAt,
      oldestUncheckedAt,
      instruction: uncheckedTurnsInstruction({
        unchecked: unchecked.length,
        unjudged: unjudged.length,
        unrecorded: recent.length,
        oldestWaitedHours:
          oldestUncheckedAt === null
            ? null
            : Math.floor((now.getTime() - Date.parse(oldestUncheckedAt)) / HOUR_MS),
        corrections,
        laterWords,
        maximumNamed: MAXIMUM_NAMED_TURNS,
        uncounted: uncounted.text,
      }),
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

/** The day's send-backs; null when they cannot be read, with the database when it is unusable. */
async function readDaySendBacks(
  repositoryRoot: string,
  now: Date,
): Promise<{ sendBacks: SendBackRead | null; unusableStore: string | null }> {
  try {
    const sendBacks = await readSendBackRecords(repositoryRoot, new Date(now.getTime() - DAY_MS));
    return { sendBacks, unusableStore: null };
  } catch (error) {
    // Shown as unknown, so it takes no other item of the report with it.
    return {
      sendBacks: null,
      unusableStore: error instanceof SendBackRecordUnreadableError ? error.path : null,
    };
  }
}

/**
 * Every turn item for the repository, ADR-0744's repeats too. A record that exists and cannot be
 * read yields the owner's item and the unrecorded turns, never the items of an empty record. The
 * breaks of a rule that has ended are in the record, and in no item.
 */
export async function readOwnerRuleTurnAttention(
  repositoryRoot: string,
  now: Date,
): Promise<OwnerRuleTurnAttentionItem[]> {
  const [record, unrecorded, authority, countedRules, { sendBacks, unusableStore }] =
    await settledReads([
      readTurnJudgmentRecord(repositoryRoot, now),
      readUnrecordedTurnJudgments(repositoryRoot, now, DAY_MS),
      // The ledger the third step's cycle reads, so the report never promises a raise it does not
      // make, as on a fresh clone whose policy names the store before this host created one.
      storeRecordedAuthority(repositoryRoot).catch(() => null),
      // Unreadable rules count none, so every rule reads as one a hold sends back, as before.
      countedOnlyRuleIds({ evidenceRoot: repositoryRoot, executionRoot: repositoryRoot, now }),
      readDaySendBacks(repositoryRoot, now),
    ]);
  if (record.status === "unreadable")
    return [
      turnJudgmentsUnreadableItem(record.reason),
      ...ruleComplianceUncheckedItems([], unrecorded, now, sendBacks, unusableStore),
    ];
  const violated = ownerRuleViolatedItems(record.entries, now, countedRules ?? [], sendBacks);
  const repeated = ownerRuleRepeatedItems(record.entries, now, authority);
  // Every repeated rule is among the violated ones. A rule that has ended asks nothing of anyone.
  const standing = await ownerRuleStandings(
    repositoryRoot,
    violated.map((item) => item.ruleId),
  );
  return [
    ...itemsOfRulesInForce(violated, standing),
    ...ruleComplianceUncheckedItems(record.entries, unrecorded, now, sendBacks, unusableStore),
    ...itemsOfRulesInForce(repeated, standing),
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
            ? `Keep ${subjectName(item.ruleId)} in the turns ahead; a break never holds a turn, and goes back at the session's next tool call`
            : `Keep ${subjectName(item.ruleId)} in the turns ahead; the next violation is held at its Stop or goes back at the next tool call`,
        inspectCommand: `lervo knowledge rules violations${item.agentId === null ? "" : ` --agent ${item.agentId}`}`,
      }
    : {
        actor: "working agent",
        consequence: null,
        waitingSince: null,
        recommendation:
          item.sendBackStoreUnusable === null
            ? "None: the next Stop of each session and the resident's next cycles judge them"
            : sendBackStoreUnusableNext(item.sendBackStoreUnusable),
        inspectCommand: "lervo knowledge rules violations",
      };
}
