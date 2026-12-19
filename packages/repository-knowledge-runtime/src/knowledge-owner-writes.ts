// The owner writer of the knowledge store (ADR-0687, rollout step 4). An owner statement of a rule
// is published with the rule's lifecycle profile and the events that record what the statement
// changed, in one version. Delivery therefore never derives a rewrite's reactivation without its
// `knowledge.rule.state_changed` event, and a byte change no owner wrote leaves the state alone.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  decideKnowledgeRuleChange,
  knowledgeRuleHeldKept,
  knowledgeRuleMergedFrom,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  knowledgeRuleUncoveredActions,
  ownerStatedKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
  sha256,
  type DurableInstructionCheckedSupersede,
  type KnowledgeItemKind,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleHeldKept,
  type KnowledgeStoreLedger,
  type KnowledgeWriteDecision,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import type { KnowledgeRuleScopeWrite } from "./knowledge-rule-scope-write.js";
import {
  KnowledgeStoreError,
  readKnowledgeStore,
  writeKnowledge,
  type KnowledgeVersionEvent,
} from "./knowledge-store.js";

export interface OwnerKnowledgeRuleWrite {
  /** Names the owner statement, such as its intake candidate, so a retry is the same request. */
  statementId: string;
  ruleId: string;
  /** The rule's full Markdown. */
  text: string;
  /** Rules the statement declares and names as replaced; each becomes `superseded` by it. */
  supersedes: readonly string[];
  /**
   * Rules the conflict check found the statement supersedes (rule lifecycle, "The later
   * statement"). Each becomes `superseded` by Lervo with the check's evidence, but only while it
   * still has the text the check judged.
   */
  checkedSupersedes?: readonly DurableInstructionCheckedSupersede[];
  /**
   * The rules the statement holds, listed as replaced but not named, and what the conflict check
   * kept of them (ADR-0782). The rule's profile records each one the version leaves in force, with
   * why, so a kept rule is never silent. Absent for a write that is no statement, such as a restore.
   */
  held?: { ruleIds: readonly string[]; checkedKept: readonly KnowledgeRuleHeldKept[] };
  /** Refuse the write once a restore returned the repository's knowledge, for intake to retry. */
  whileStoreAuthority?: boolean;
  /**
   * The scope decision intake derived for this text (ADR-0732),
   * published with the text in the same version. A decision for another text, or for a
   * text that names its own scope, is left out, and the resident derives the rule.
   */
  scope?: KnowledgeRuleScopeWrite;
  /**
   * The enforcement profile intake derived for this text (ADR-0743), published in the same version.
   * A profile for another text is left out, and the profile the same text already has is kept.
   */
  enforcement?: KnowledgeRuleEnforcement;
  now?: Date;
}

interface PendingChange {
  itemId: string;
  kind: KnowledgeItemKind;
  bytes: Uint8Array;
}

/** The rule's current profile, or null when the store holds no readable rule under that ID. */
async function currentProfile(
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

function profileChange(profile: StoredKnowledgeRuleProfile): PendingChange {
  return {
    itemId: knowledgeRuleProfileItemId(profile.ruleId),
    kind: "rule_profile",
    bytes: serializeKnowledgeRuleProfile(profile),
  };
}

function stateEvent(
  storage: KnowledgeStoreStorage,
  input: {
    ruleId: string;
    version: number;
    fromState: string | null;
    toState: string;
    reason: "stated" | "newer_statement" | "merged";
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
  reason: "newer_statement" | "merged";
  /** Set for a rule the conflict check judged: its text then and its evidence. */
  checked?: DurableInstructionCheckedSupersede;
}

/** The named rules, then each checked rule the statement does not also name. */
function supersedesOf(input: OwnerKnowledgeRuleWrite): Supersede[] {
  const named = new Set(input.supersedes);
  return [
    ...[...named].map((ruleId) => ({ ruleId, reason: "newer_statement" as const })),
    ...(input.checkedSupersedes ?? [])
      .filter((checked) => !named.has(checked.ruleId))
      .map((checked) => ({ ruleId: checked.ruleId, reason: checked.reason, checked })),
  ].sort((left, right) => left.ruleId.localeCompare(right.ruleId));
}

/**
 * The superseded profile of each rule the statement replaces, with its event. A rule the store
 * does not hold, one already superseded or retired, or a checked rule whose text changed since
 * the check is left as it is.
 */
async function supersededRules(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  input: OwnerKnowledgeRuleWrite,
): Promise<{
  changes: PendingChange[];
  events: ((version: number) => KnowledgeVersionEvent)[];
  checkedRuleIds: string[];
  /** The checked rules superseded as `merged`, which become the statement's sources. */
  mergedRuleIds: string[];
}> {
  const changes: PendingChange[] = [];
  const events: ((version: number) => KnowledgeVersionEvent)[] = [];
  const checkedRuleIds: string[] = [];
  const mergedRuleIds: string[] = [];
  for (const { ruleId, reason, checked } of supersedesOf(input)) {
    if (ruleId === input.ruleId) continue;
    const current = await currentProfile(storage, ledger, ruleId);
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
    changes.push(profileChange({ ...current, ...decision.next }));
    if (checked !== undefined) checkedRuleIds.push(ruleId);
    if (reason === "merged") mergedRuleIds.push(ruleId);
    events.push((version) =>
      stateEvent(storage, {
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
  return { changes, events, checkedRuleIds, mergedRuleIds };
}

/**
 * The stated profile with what this statement decided about the rules it held: each it left in
 * force, with why, and each merged into it as a source (rule lifecycle, "Merging"). A statement
 * that held nothing records nothing kept, so an earlier statement's list never outlives it.
 */
async function withHeldDecisions(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  profile: StoredKnowledgeRuleProfile,
  input: OwnerKnowledgeRuleWrite,
  replaced: { checkedRuleIds: readonly string[]; mergedRuleIds: readonly string[] },
): Promise<{ profile: StoredKnowledgeRuleProfile; heldKept: KnowledgeRuleHeldKept[] }> {
  // The stated profile carries no earlier `heldKept`: each statement records only what it held.
  const { mergedFrom: listed, ...rest } = profile;
  // A held rule another write superseded or retired after planning is out of force, not kept.
  const inForce: string[] = [];
  for (const ruleId of input.held?.ruleIds ?? []) {
    const state = (await currentProfile(storage, ledger, ruleId))?.state;
    if (state !== "superseded" && state !== "retired") inForce.push(ruleId);
  }
  const heldKept =
    input.held === undefined
      ? []
      : knowledgeRuleHeldKept({
          ownRuleId: input.ruleId,
          heldRuleIds: inForce,
          checkedKept: input.held.checkedKept,
          checkedSupersededRuleIds: (input.checkedSupersedes ?? []).map((entry) => entry.ruleId),
          supersededRuleIds: replaced.checkedRuleIds,
        });
  const mergedFrom = knowledgeRuleMergedFrom(listed, replaced.mergedRuleIds);
  return {
    profile: {
      ...rest,
      ...(heldKept.length === 0 ? {} : { heldKept }),
      ...(mergedFrom === undefined ? {} : { mergedFrom }),
    },
    heldKept,
  };
}

/**
 * An owner statement's write. `enforcementCarried`: the version it published stored the
 * enforcement profile the statement brought, so intake reports only a profile a version holds.
 */
export type OwnerKnowledgeRuleWritten = KnowledgeWriteDecision & {
  enforcementCarried: boolean;
  /** The checked rules the published version superseded; empty when it published nothing. */
  checkedSupersededRuleIds: string[];
  /**
   * The held rules the statement leaves in force, with why. A published version records them in the
   * rule's profile; a statement already applied recorded them when it was.
   */
  heldKept: KnowledgeRuleHeldKept[];
};

/** How often a statement is decided again when another write changed a profile under it. */
const OWNER_WRITE_ATTEMPTS = 3;

/**
 * Publishes an owner statement of one rule: its text, the profile the statement gives it, with
 * the scope and enforcement intake derived for the text, and `knowledge.rule.state_changed` and `weight_changed`
 * events (`by: owner`, `reason: stated`) in the same version. A rule the statement replaces becomes `superseded` in that version too. A
 * statement that changes nothing publishes nothing.
 */
export async function writeOwnerKnowledgeRule(
  storage: KnowledgeStoreStorage,
  input: OwnerKnowledgeRuleWrite,
): Promise<OwnerKnowledgeRuleWritten> {
  // A profile another write changed first is decided again on the new one, so the statement's
  // events always name the state it really changed (rule lifecycle).
  for (let attempt = 1; ; attempt += 1) {
    const decision = await attemptOwnerKnowledgeRule(storage, input);
    if (decision.outcome !== "rejected") return decision;
    if (decision.failureCode !== "base_superseded")
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `Owner rule ${input.ruleId} was not stored (${decision.failureCode}).`,
      );
    if (attempt >= OWNER_WRITE_ATTEMPTS)
      throw new KnowledgeStoreError(
        "knowledge_write_raced",
        `Owner rule ${input.ruleId}'s profile changed under each of ${OWNER_WRITE_ATTEMPTS} attempts; it was not stored, and the statement is tried again.`,
      );
  }
}

async function attemptOwnerKnowledgeRule(
  storage: KnowledgeStoreStorage,
  input: OwnerKnowledgeRuleWrite,
): Promise<OwnerKnowledgeRuleWritten> {
  const ledger = readKnowledgeStore(storage);
  const bytes = new TextEncoder().encode(input.text);
  const contentHash = sha256(bytes);
  const rule = knowledgeRuleProfile(input.ruleId, input.text, contentHash);
  if (rule === null)
    throw new KnowledgeStoreError(
      "knowledge_content_invalid",
      `Owner rule ${input.ruleId} has no title.`,
    );
  const previous = await currentProfile(storage, ledger, input.ruleId);
  const stated = ownerStatedKnowledgeRuleProfile(rule, previous);
  const { scope } = input;
  const scoped: StoredKnowledgeRuleProfile =
    scope !== undefined &&
    scope.ruleId === input.ruleId &&
    scope.derivation.basedOn === contentHash &&
    rule.scopeStated !== true
      ? {
          ...stated.profile,
          scope: scope.scope,
          documents: scope.documents,
          scopeDerivation: scope.derivation,
        }
      : stated.profile;
  // A profile is carried only on its text, onto a rule with none, and when it covers every action
  // of the scope stored with it (ADR-0852); otherwise the resident derives one for that scope.
  const enforced: StoredKnowledgeRuleProfile =
    input.enforcement?.basedOn === contentHash &&
    scoped.enforcement === undefined &&
    knowledgeRuleUncoveredActions(scoped.scope.actions, input.enforcement).length === 0
      ? { ...scoped, enforcement: input.enforcement }
      : scoped;
  const replaced = await supersededRules(storage, ledger, input);
  const { profile, heldKept } = await withHeldDecisions(storage, ledger, enforced, input, replaced);
  const changes: PendingChange[] = [
    { itemId: input.ruleId, kind: "owner_rule", bytes },
    profileChange(profile),
    ...replaced.changes,
  ];
  const hashed = changes.map((change) => ({ ...change, contentHash: sha256(change.bytes) }));
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ statement: input.statementId, ruleId: input.ruleId, contentHash })).slice(7, 31)}`,
      origin: "owner",
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: hashed.map(({ itemId, kind, contentHash: hash }) => ({
        itemId,
        kind,
        contentHash: hash,
      })),
    },
    contents: new Map(hashed.map((change) => [change.contentHash, change.bytes])),
    writer: "local",
    ...(input.now === undefined ? {} : { now: input.now }),
    whileStoreAuthority: input.whileStoreAuthority ?? false,
    withVersion: (version) => [
      ...(stated.state === null
        ? []
        : [
            stateEvent(storage, {
              ruleId: input.ruleId,
              version,
              ...stated.state,
              reason: "stated",
              supersededBy: null,
            }),
          ]),
      ...(stated.weight === null
        ? []
        : [
            {
              type: "knowledge.rule.weight_changed" as const,
              payload: {
                projectId: storage.manifest.projectId,
                ruleId: input.ruleId,
                version,
                ...stated.weight,
                by: "owner",
                reason: "stated",
                evidenceRefs: [],
              },
            },
          ]),
      ...replaced.events.map((event) => event(version)),
    ],
  });
  const enforcementCarried =
    decision.outcome === "publish" &&
    input.enforcement !== undefined &&
    profile.enforcement === input.enforcement;
  return {
    ...decision,
    enforcementCarried,
    checkedSupersededRuleIds: decision.outcome === "publish" ? replaced.checkedRuleIds : [],
    heldKept,
  };
}
