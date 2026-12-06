// ADR-0743, "Every rule records where it is enforced": stores a rule's enforcement profile as a new
// version of its `rule_profile` item, beside its scope, so the version is its evidence and the
// profile before it can be stated again. A rule's text never changes for it.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeAuthority,
  knowledgeRuleEnforcementProblem,
  knowledgeRuleProfileItemId,
  serializeKnowledgeRuleProfile,
  sha256,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleEnforcementPoint,
  type KnowledgeRuleEnforcementPointKind,
  type KnowledgeRuleUnenforcedReason,
} from "@lervo/repository-knowledge";

import { readKnowledgeRuleProfile, type KnowledgeRuleRestorer } from "./knowledge-rule-changes.js";
import { KnowledgeStoreError, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

export interface KnowledgeRuleEnforcementInput {
  ruleId: string;
  points: KnowledgeRuleEnforcementPoint[];
  none: KnowledgeRuleUnenforcedReason | null;
  noMechanism: KnowledgeRuleEnforcementPointKind[];
  /** Who decided it: the owner at a terminal, or Lervo with the evidence it rests on. */
  decider: KnowledgeRuleRestorer;
  now?: Date;
}

/** How often the write is tried again when another write changed the store under it. */
const ATTEMPTS = 3;

/**
 * Stores the profile on the rule's current text. Null when the store already holds the same
 * points, reason, and gaps for that text, so no version asks every session to acknowledge again.
 */
export async function recordKnowledgeRuleEnforcement(
  storage: KnowledgeStoreStorage,
  input: KnowledgeRuleEnforcementInput,
): Promise<{ version: number; enforcement: KnowledgeRuleEnforcement } | null> {
  const now = input.now ?? new Date();
  for (let attempt = 1; ; attempt += 1) {
    const written = await attemptEnforcement(storage, input, now);
    if (written !== "base_superseded") return written;
    if (attempt >= ATTEMPTS)
      throw new KnowledgeStoreError(
        "knowledge_write_raced",
        `The store changed under each of ${ATTEMPTS} attempts; rule ${input.ruleId}'s enforcement profile was not stored.`,
      );
  }
}

const sameProfile = (left: KnowledgeRuleEnforcement, right: KnowledgeRuleEnforcement) =>
  left.basedOn === right.basedOn &&
  canonicalJson([left.points, left.none, left.noMechanism]) ===
    canonicalJson([right.points, right.none, right.noMechanism]);

async function attemptEnforcement(
  storage: KnowledgeStoreStorage,
  input: KnowledgeRuleEnforcementInput,
  now: Date,
): Promise<{ version: number; enforcement: KnowledgeRuleEnforcement } | null | "base_superseded"> {
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      "This repository still holds its owner rules, so their enforcement is not in the store yet.",
    );
  const current = await readKnowledgeRuleProfile(storage, ledger, input.ruleId);
  const enforcement: KnowledgeRuleEnforcement = {
    basedOn: current.basedOn,
    points: [...input.points].sort((left, right) => (left.point < right.point ? -1 : 1)),
    none: input.none,
    noMechanism: [...new Set(input.noMechanism)].sort(),
    by: input.decider.by,
    evidenceRefs: input.decider.by === "lervo" ? [...input.decider.evidenceRefs] : [],
    decidedAt: now.toISOString(),
  };
  const problem = knowledgeRuleEnforcementProblem(enforcement);
  if (problem !== null)
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId}'s enforcement profile was not stored: ${problem}.`,
    );
  if (current.enforcement !== undefined && sameProfile(current.enforcement, enforcement))
    return null;
  const bytes = serializeKnowledgeRuleProfile({ ...current, enforcement });
  const contentHash = sha256(bytes);
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ enforcement: contentHash, base: ledger.version })).slice(7, 31)}`,
      origin: input.decider.by,
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [
        { itemId: knowledgeRuleProfileItemId(input.ruleId), kind: "rule_profile", contentHash },
      ],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
    now,
    whileStoreAuthority: true,
  });
  if (decision.outcome === "rejected" && decision.failureCode === "base_superseded")
    return "base_superseded";
  if (decision.outcome !== "publish" && decision.outcome !== "already_applied")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId}'s enforcement profile was not stored (${decision.outcome}).`,
    );
  return { version: decision.version, enforcement };
}
