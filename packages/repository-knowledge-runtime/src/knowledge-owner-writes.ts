// The owner writer of the knowledge store (ADR-0687, rollout step 4). An owner statement of a rule
// is published with the rule's lifecycle profile and the events that record what the statement
// changed, in one version. Delivery therefore never derives a rewrite's reactivation without its
// `knowledge.rule.state_changed` event, and a byte change no owner wrote leaves the state alone.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  decideKnowledgeRuleChange,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  ownerStatedKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
  sha256,
  type KnowledgeItemKind,
  type KnowledgeRuleEnforcement,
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
    reason: "stated" | "newer_statement";
    supersededBy: string | null;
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
      by: "owner",
      reason: input.reason,
      supersededBy: input.supersededBy,
      evidenceRefs: [],
    },
  };
}

/**
 * The superseded profile of each rule the statement replaces, with its event. A rule the store
 * does not hold, or one already superseded or retired, is left as it is.
 */
async function supersededRules(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  input: OwnerKnowledgeRuleWrite,
): Promise<{ changes: PendingChange[]; events: ((version: number) => KnowledgeVersionEvent)[] }> {
  const changes: PendingChange[] = [];
  const events: ((version: number) => KnowledgeVersionEvent)[] = [];
  for (const ruleId of [...new Set(input.supersedes)].sort()) {
    if (ruleId === input.ruleId) continue;
    const current = await currentProfile(storage, ledger, ruleId);
    if (current === null) continue;
    const decision = decideKnowledgeRuleChange(current, {
      kind: "state",
      toState: "superseded",
      reason: "newer_statement",
      by: "owner",
      supersededBy: input.ruleId,
      evidenceRefs: [],
    });
    if (decision.outcome === "refused") continue;
    changes.push(profileChange({ ...current, ...decision.next }));
    events.push((version) =>
      stateEvent(storage, {
        ruleId,
        version,
        fromState: current.state,
        toState: "superseded",
        reason: "newer_statement",
        supersededBy: input.ruleId,
      }),
    );
  }
  return { changes, events };
}

/**
 * An owner statement's write. `enforcementCarried`: the version it published stored the
 * enforcement profile the statement brought, so intake reports only a profile a version holds.
 */
export type OwnerKnowledgeRuleWritten = KnowledgeWriteDecision & { enforcementCarried: boolean };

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
  const profile: StoredKnowledgeRuleProfile =
    input.enforcement?.basedOn === contentHash && scoped.enforcement === undefined
      ? { ...scoped, enforcement: input.enforcement }
      : scoped;
  const replaced = await supersededRules(storage, ledger, input);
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
  return { ...decision, enforcementCarried };
}
