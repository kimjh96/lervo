// What an owner statement replaces in the knowledge store: the rules that go out of force with it,
// each with its superseded profile and `knowledge.rule.state_changed` event, and the refusal of a
// restatement whose rules changed after it was planned (ADR-0938). The owner writer publishes them
// in the version that carries the statement.
import { inOneOrder } from "@lervo/name-order-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  decideKnowledgeRuleChange,
  knowledgeRuleProfileItemId,
  serializeKnowledgeRuleProfile,
  type DurableInstructionCheckedReplacedPart,
  type KnowledgeItemKind,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import type { CheckedRuleSupersede } from "./knowledge-rule-conflict-check.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { KnowledgeStoreError, type KnowledgeVersionEvent } from "./knowledge-store.js";

/** The rule an owner statement states, and the rules that statement replaces. */
export interface OwnerRuleReplacement {
  ruleId: string;
  /** Rules the statement declares and names as replaced; each becomes `superseded` by it. */
  supersedes: readonly string[];
  /**
   * ADR-0938: the rule stated again from its own earlier words, one of `supersedes`. Written only
   * while that ends this rule and brings back none out of force; else the plan is out of date.
   */
  restates?: string;
  /**
   * Rules the conflict check found the statement supersedes (rule lifecycle, "The later
   * statement"). Each becomes `superseded` by Lervo with the check's evidence, but only while it
   * still has the text the check judged.
   */
  checkedSupersedes?: readonly CheckedRuleSupersede[];
  /**
   * Rules the check found the statement replaces only in part. Each stays in force, and its
   * profile names the replaced sentences, under the same condition on its text.
   */
  checkedReplacedParts?: readonly DurableInstructionCheckedReplacedPart[];
}

export interface PendingRuleChange {
  itemId: string;
  kind: KnowledgeItemKind;
  bytes: Uint8Array;
}

/** The rule's current profile, or null when the store holds no readable rule under that ID. */
export async function currentRuleProfile(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
): Promise<StoredKnowledgeRuleProfile | null> {
  if (ledger.items.get(ruleId)?.kind !== "owner_rule") return null;
  try {
    return await readKnowledgeRuleProfile(storage, ledger, ruleId);
  } catch (error) {
    // A stored rule without a title has no lifecycle to carry over; the statement starts one.
    if (error instanceof KnowledgeStoreError && error.code === "knowledge_rule_missing")
      return null;
    throw error;
  }
}

export function ruleProfileChange(profile: StoredKnowledgeRuleProfile): PendingRuleChange {
  return {
    itemId: knowledgeRuleProfileItemId(profile.ruleId),
    kind: "rule_profile",
    bytes: serializeKnowledgeRuleProfile(profile),
  };
}

export function ruleStateEvent(
  storage: KnowledgeStoreStorage,
  input: {
    ruleId: string;
    version: number;
    fromState: string | null;
    toState: string;
    reason: "stated" | "ended" | CheckedRuleSupersede["reason"];
    supersededBy: string | null;
    /** Lervo's change names its evidence; the owner's statement is its own. */
    checked?: { evidenceRefs: readonly string[] };
  },
): KnowledgeVersionEvent {
  return {
    type: "knowledge.rule.state_changed",
    payload: {
      projectId: storage.manifest.projectId,
      ruleId: input.ruleId,
      version: input.version,
      fromState: input.fromState,
      toState: input.toState,
      by: input.checked === undefined ? "owner" : "lervo",
      reason: input.reason,
      supersededBy: input.supersededBy,
      evidenceRefs: input.checked === undefined ? [] : [...input.checked.evidenceRefs],
    },
  };
}

interface Supersede {
  ruleId: string;
  reason: CheckedRuleSupersede["reason"];
  /** Set for a rule the conflict check judged: its text then and its evidence. */
  checked?: CheckedRuleSupersede;
}

/** The named rules, then each checked rule the statement does not also name. */
function supersedesOf(input: OwnerRuleReplacement): Supersede[] {
  const named = new Set(input.supersedes);
  return [
    ...[...named].map((ruleId) => ({ ruleId, reason: "newer_statement" as const })),
    ...(input.checkedSupersedes ?? [])
      .filter((checked) => !named.has(checked.ruleId))
      .map((checked) => ({ ruleId: checked.ruleId, reason: checked.reason, checked })),
  ].sort((left, right) => inOneOrder(left.ruleId, right.ruleId));
}

/**
 * The superseded profile of each rule the statement replaces, with its event. A rule the store
 * does not hold, one already superseded or retired, or a checked rule whose text changed since
 * the check is left as it is.
 */
export async function supersededRules(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  input: OwnerRuleReplacement,
): Promise<{
  changes: PendingRuleChange[];
  events: ((version: number) => KnowledgeVersionEvent)[];
  /** Every rule superseded, named or checked. */
  supersededRuleIds: string[];
  checkedRuleIds: string[];
  /** The checked rules superseded as `merged`, which become the statement's sources. */
  mergedRuleIds: string[];
}> {
  const changes: PendingRuleChange[] = [];
  const events: ((version: number) => KnowledgeVersionEvent)[] = [];
  const supersededRuleIds: string[] = [];
  const checkedRuleIds: string[] = [];
  const mergedRuleIds: string[] = [];
  for (const { ruleId, reason, checked } of supersedesOf(input)) {
    if (ruleId === input.ruleId) continue;
    const current = await currentRuleProfile(storage, ledger, ruleId);
    if (current === null) continue;
    if (checked !== undefined && ledger.items.get(ruleId)?.contentHash !== checked.olderContentHash)
      continue;
    const decision = decideKnowledgeRuleChange(current, {
      kind: "state",
      toState: "superseded",
      reason,
      by: checked === undefined ? "owner" : "lervo",
      supersededBy: input.ruleId,
      evidenceRefs: checked === undefined ? [] : checked.evidenceRefs,
    });
    if (decision.outcome === "refused") continue;
    changes.push(ruleProfileChange({ ...current, ...decision.next }));
    supersededRuleIds.push(ruleId);
    if (checked !== undefined) checkedRuleIds.push(ruleId);
    if (reason === "merged") mergedRuleIds.push(ruleId);
    events.push((version) =>
      ruleStateEvent(storage, {
        ruleId,
        version,
        fromState: current.state,
        toState: "superseded",
        reason,
        supersededBy: input.ruleId,
        ...(checked === undefined ? {} : { checked }),
      }),
    );
  }
  return { changes, events, supersededRuleIds, checkedRuleIds, mergedRuleIds };
}

/** Refuses a restatement whose rules changed after it was planned; intake plans it again. */
export function assertRestatementStands(
  input: OwnerRuleReplacement,
  previous: StoredKnowledgeRuleProfile | null,
  superseded: readonly PendingRuleChange[],
): void {
  if (input.restates === undefined || previous?.state === "active") return;
  const ended = knowledgeRuleProfileItemId(input.restates);
  if (previous === null && superseded.some((change) => change.itemId === ended)) return;
  throw new KnowledgeStoreError(
    "knowledge_write_raced",
    `Owner rule ${input.ruleId} or ${input.restates}, which it restates, changed after the plan; it was not stored, and the statement is planned again.`,
  );
}
