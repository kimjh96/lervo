// Rule lifecycle changes in the store (ADR-0687, rule lifecycle): a decided change becomes a new
// version of the rule's `rule_profile` item, and an event names that version and its evidence.
// The rule's own text never changes, and `lervo knowledge rules restore` undoes any change.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  decideKnowledgeRuleChange,
  initialKnowledgeRuleProfile,
  knowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  parseKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
  sha256,
  type KnowledgeRuleChangeDecision,
  type KnowledgeRuleChangeRequest,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  KnowledgeStoreError,
  readKnowledgeContent,
  readKnowledgeStore,
  recordKnowledgeRuleChange,
  writeKnowledge,
} from "./knowledge-store.js";

/** The rule's current profile: its stored one, or what its text's frontmatter says. */
export async function readKnowledgeRuleProfile(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
): Promise<StoredKnowledgeRuleProfile> {
  const rule = ledger.items.get(ruleId);
  if (rule === undefined || rule.kind !== "owner_rule")
    throw new KnowledgeStoreError(
      "knowledge_rule_missing",
      `The store has no owner rule ${ruleId}.`,
    );
  const stored = ledger.items.get(knowledgeRuleProfileItemId(ruleId));
  if (stored !== undefined) {
    const profile = parseKnowledgeRuleProfile(
      await readKnowledgeContent(storage, stored.contentHash),
    );
    if (profile !== null && profile.ruleId === ruleId) return profile;
  }
  const bytes = await readKnowledgeContent(storage, rule.contentHash);
  const fromText = knowledgeRuleProfile(ruleId, new TextDecoder().decode(bytes), rule.contentHash);
  if (fromText === null)
    throw new KnowledgeStoreError("knowledge_rule_missing", `Owner rule ${ruleId} has no title.`);
  return initialKnowledgeRuleProfile(fromText);
}

/**
 * Decides and stores one change to a rule's state or weight, then records it. A refused change
 * stores nothing and says why. Only a store that holds the rules can change them; while the
 * repository holds them, its rule files are changed as before.
 */
export async function changeKnowledgeRule(
  storage: KnowledgeStoreStorage,
  input: { ruleId: string; request: KnowledgeRuleChangeRequest; now?: Date },
): Promise<{ version: number; eventId: string; profile: StoredKnowledgeRuleProfile }> {
  const now = input.now ?? new Date();
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      "This repository still holds its owner rules, so their lifecycle is not in the store yet.",
    );
  const current = await readKnowledgeRuleProfile(storage, ledger, input.ruleId);
  const decision: KnowledgeRuleChangeDecision = decideKnowledgeRuleChange(current, input.request);
  if (decision.outcome === "refused")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId} cannot change that way: ${decision.refusal}.`,
    );
  const next: StoredKnowledgeRuleProfile = { ...current, ...decision.next };
  const bytes = serializeKnowledgeRuleProfile(next);
  const contentHash = sha256(bytes);
  const written = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ ruleId: input.ruleId, base: ledger.version, request: input.request })).slice(7, 31)}`,
      origin: input.request.by,
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [
        { itemId: knowledgeRuleProfileItemId(input.ruleId), kind: "rule_profile", contentHash },
      ],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
    now,
  });
  if (written.outcome !== "publish" && written.outcome !== "already_applied")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId}'s change was not stored (${written.outcome}).`,
    );
  const request = input.request;
  const eventId = recordKnowledgeRuleChange(
    storage,
    request.kind === "state"
      ? {
          kind: "state",
          ruleId: input.ruleId,
          version: written.version,
          fromState: current.state,
          toState: request.toState,
          by: request.by,
          reason: request.reason,
          supersededBy: next.supersededBy,
          evidenceRefs: request.evidenceRefs,
        }
      : {
          kind: "weight",
          ruleId: input.ruleId,
          version: written.version,
          fromWeight: current.weight,
          toWeight: request.toWeight,
          by: request.by,
          reason: request.reason,
          evidenceRefs: request.evidenceRefs,
        },
    now,
  );
  return { version: written.version, eventId, profile: next };
}

/** `lervo knowledge rules restore`: the owner returns a rule to `active`, its text unchanged. */
export function restoreKnowledgeRule(
  storage: KnowledgeStoreStorage,
  input: { ruleId: string; now?: Date },
) {
  return changeKnowledgeRule(storage, {
    ruleId: input.ruleId,
    request: {
      kind: "state",
      toState: "active",
      reason: "restored",
      by: "owner",
      evidenceRefs: [],
    },
    ...(input.now === undefined ? {} : { now: input.now }),
  });
}
