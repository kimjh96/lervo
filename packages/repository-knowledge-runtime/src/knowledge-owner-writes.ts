// The owner writer of the knowledge store (ADR-0687, rollout step 4). An owner statement of a rule
// is published with the rule's lifecycle profile and the events that record what the statement
// changed, in one version. Delivery therefore never derives a rewrite's reactivation without its
// `knowledge.rule.state_changed` event, and a byte change no owner wrote leaves the state alone.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeRuleHeldKept,
  knowledgeRuleLinks,
  maximumKnowledgeRuleMergedFrom,
  knowledgeRuleProfile,
  knowledgeRuleUncoveredActions,
  ownerStatedKnowledgeRuleProfile,
  sha256,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleHeldKept,
  type KnowledgeRuleReturnedPart,
  type KnowledgeStoreLedger,
  type KnowledgeWriteDecision,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  assertRestatementStands,
  currentRuleProfile,
  ruleProfileChange,
  ruleStateEvent,
  supersededRules,
  type OwnerRuleReplacement,
  type PendingRuleChange,
} from "./knowledge-owner-replacements.js";
import { partlyReplacedRules } from "./knowledge-owner-replaced-parts.js";
import {
  knowledgeRuleScopeTakenBackSince,
  type KnowledgeRuleScopeWrite,
} from "./knowledge-rule-scope-write.js";
import { KnowledgeStoreError, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

export interface OwnerKnowledgeRuleWrite extends OwnerRuleReplacement {
  /** Names the owner statement, such as its intake candidate, so a retry is the same request. */
  statementId: string;
  /** The rule's full Markdown. */
  text: string;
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

/**
 * The stated profile with what this statement decided about the rules it held: each it left in
 * force, with why, each merged into it as a source (rule lifecycle, "Merging"), and each it
 * replaced in part. It also records the sentences that hold again because it ended the rule that
 * had replaced them. A statement that held nothing records nothing kept, so an earlier statement's
 * list never outlives it.
 */
async function withHeldDecisions(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  profile: StoredKnowledgeRuleProfile,
  input: OwnerKnowledgeRuleWrite,
  replaced: {
    checkedRuleIds: readonly string[];
    mergedRuleIds: readonly string[];
    partlyReplacedRuleIds: readonly string[];
    partlyReplaces: readonly string[];
    returnedParts: readonly KnowledgeRuleReturnedPart[];
  },
): Promise<{ profile: StoredKnowledgeRuleProfile; heldKept: KnowledgeRuleHeldKept[] }> {
  // The stated profile carries no earlier `heldKept` or `returnedParts`: each statement records
  // only its own.
  const { mergedFrom: listed, partlyReplaces: listedInPart, ...rest } = profile;
  // A held rule another write superseded or retired after planning is out of force, not kept.
  const inForce: string[] = [];
  const checkedReplaced = [
    ...(input.checkedSupersedes ?? []),
    ...(input.checkedReplacedParts ?? []),
  ].map((entry) => entry.ruleId);
  // Besides the rules the statement holds, the check judges the ones a rule it ends had replaced in
  // part, and a rule whose sentences came back stays beside it whether it was judged or not.
  const beside = new Set([
    ...(input.held?.ruleIds ?? []),
    ...(input.held?.checkedKept ?? []).map((entry) => entry.ruleId),
    ...checkedReplaced,
    ...replaced.returnedParts.map((entry) => entry.ruleId),
  ]);
  for (const ruleId of beside) {
    const state = (await currentRuleProfile(storage, ledger, ruleId))?.state;
    if (state !== "superseded" && state !== "retired") inForce.push(ruleId);
  }
  const heldKept =
    input.held === undefined
      ? []
      : knowledgeRuleHeldKept({
          ownRuleId: input.ruleId,
          heldRuleIds: inForce,
          checkedKept: input.held.checkedKept,
          checkedReplacedRuleIds: checkedReplaced,
          replacedRuleIds: [...replaced.checkedRuleIds, ...replaced.partlyReplacedRuleIds],
        });
  const mergedFrom = knowledgeRuleLinks(listed, replaced.mergedRuleIds)?.slice(
    -maximumKnowledgeRuleMergedFrom,
  );
  // Every link stays, also to a rule this version ends: its marks come back when it is restored.
  const partlyReplaces = knowledgeRuleLinks(listedInPart, replaced.partlyReplaces);
  return {
    profile: {
      ...rest,
      ...(heldKept.length === 0 ? {} : { heldKept }),
      ...(mergedFrom === undefined ? {} : { mergedFrom }),
      ...(partlyReplaces === undefined ? {} : { partlyReplaces }),
      ...(replaced.returnedParts.length === 0
        ? {}
        : { returnedParts: [...replaced.returnedParts] }),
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
  /** The scope given was left out: the text's scope was taken back while it was derived. */
  scopeTakenBack: boolean;
  /** The checked rules the published version superseded; empty when it published nothing. */
  checkedSupersededRuleIds: string[];
  /** The checked rules that stay in force with sentences this statement replaced. */
  partlyReplacedRuleIds: string[];
  /**
   * The sentences of older rules in force that hold again, because the statement ended the rule
   * that had replaced them. The rule's profile records them.
   */
  returnedParts: KnowledgeRuleReturnedPart[];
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
  const previous = await currentRuleProfile(storage, ledger, input.ruleId);
  const stated = ownerStatedKnowledgeRuleProfile(rule, previous);
  const { scope } = input;
  // The same text can lose its scope to a take-back while intake derives it; that stands.
  const scopeTakenBack = scope !== undefined && knowledgeRuleScopeTakenBackSince(previous, scope);
  const scoped: StoredKnowledgeRuleProfile =
    scope !== undefined &&
    scope.ruleId === input.ruleId &&
    scope.derivation.basedOn === contentHash &&
    rule.scopeStated !== true &&
    !scopeTakenBack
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
  assertRestatementStands(input, previous, replaced.changes);
  const partly = await partlyReplacedRules(storage, ledger, input, {
    ruleIds: new Set(replaced.supersededRuleIds),
    mergedRuleIds: replaced.mergedRuleIds,
    statedAgain: ledger.items.get(input.ruleId)?.contentHash === contentHash,
  });
  const { profile, heldKept } = await withHeldDecisions(storage, ledger, enforced, input, {
    ...replaced,
    ...partly,
  });
  const changes: PendingRuleChange[] = [
    { itemId: input.ruleId, kind: "owner_rule", bytes },
    ruleProfileChange(profile),
    ...replaced.changes,
    ...partly.changes,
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
            ruleStateEvent(storage, {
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
    scopeTakenBack,
    checkedSupersededRuleIds: decision.outcome === "publish" ? replaced.checkedRuleIds : [],
    partlyReplacedRuleIds: partly.partlyReplacedRuleIds,
    returnedParts: partly.returnedParts,
    heldKept,
  };
}
