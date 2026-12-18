import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  knowledgeItemHashAt,
  knowledgeRuleInForce,
  knowledgeRuleProfileItemId,
  knowledgeRuleSetDigest,
  type KnowledgeRuleState,
  type KnowledgeStoreLedger,
  ownerKnowledgeKind,
} from "@lervo/repository-knowledge";

import { readKnowledgeStore, recordKnowledgeStoreEvent } from "./knowledge-store.js";
import { readStoredKnowledgeRule } from "./knowledge-store-reads.js";
import {
  KnowledgeStoreError,
  requireMemoryWritable,
  requireWritable,
} from "./knowledge-store-writability.js";

/**
 * Records that a session saw a version. The acknowledgement keeps that version's rule-set digest;
 * the gate compares digests, so a later version with the same rule text holds nothing. While the
 * repository holds its rules, the store's versions carry none of them: the acknowledgement keeps
 * the digest of the checkout's rule files, which delivery named, as `checkoutRuleSetDigest`.
 *
 * Every applied rule must be in force in the rule set the acknowledgement names: the version's
 * owner rules in the store, or the checkout's rules while the repository holds them. A rule
 * outside that set, or superseded or retired in it, was never delivered, so nothing is recorded.
 * A rule that cannot be read has an unknown state and is not refused for it: delivery names it.
 */
export async function acknowledgeKnowledge(
  storage: KnowledgeStoreStorage,
  input: {
    sessionDigest: string;
    agentId: string;
    version: number;
    appliedRuleIds: readonly string[];
    /** The digest of the rules the session's checkout delivers now. */
    checkoutRuleSetDigest: string;
    /**
     * The rules the session's checkout holds now, each with its state; `null` for a rule that
     * cannot be read.
     */
    checkoutRules: readonly { ruleId: string; state: KnowledgeRuleState | null }[];
    /** Memory entries the agent says it applied (ADR-0693); schema 21 only. */
    appliedMemoryIds?: readonly string[];
    now?: Date;
  },
): Promise<{ version: number; ruleSetDigest: string }> {
  requireWritable(storage);
  const appliedMemoryIds = [...new Set(input.appliedMemoryIds ?? [])].sort();
  if (appliedMemoryIds.length > 0) requireMemoryWritable(storage);
  const ledger = readKnowledgeStore(storage);
  if (!Number.isInteger(input.version) || input.version < 0 || input.version > ledger.version)
    throw new KnowledgeStoreError(
      "knowledge_acknowledgement_invalid",
      `Version ${input.version} does not exist; the store is at version ${ledger.version}.`,
    );
  const repositoryHoldsRules =
    knowledgeAuthority(ledger, storage.manifest.projectId) === "repository";
  // Version 0 is the empty store: no owner rules.
  const ruleSetDigest = repositoryHoldsRules
    ? input.checkoutRuleSetDigest
    : (ledger.versions[input.version - 1]?.ruleSetDigest ?? knowledgeRuleSetDigest([]));
  const appliedRuleIds = [...new Set(input.appliedRuleIds)].sort();
  const checkoutRules = new Map(input.checkoutRules.map((rule) => [rule.ruleId, rule.state]));
  const standings = await Promise.all(
    appliedRuleIds.map((ruleId) =>
      repositoryHoldsRules
        ? checkoutRules.has(ruleId)
          ? (checkoutRules.get(ruleId) ?? null)
          : "absent"
        : storedRuleStanding(storage, ledger, ruleId, input.version),
    ),
  );
  const refused = refusedAppliedRules(appliedRuleIds, standings);
  if (refused.length > 0)
    throw new KnowledgeStoreError(
      "knowledge_acknowledgement_invalid",
      `${refused
        .map(({ standing, ruleIds }) =>
          refusalClause(ruleIds, standing, repositoryHoldsRules ? null : input.version),
        )
        .join("; ")}; nothing was recorded.`,
    );
  const payload = {
    sessionDigest: input.sessionDigest,
    agentId: input.agentId,
    version: input.version,
    ruleSetDigest,
    appliedRuleIds,
    ...(appliedMemoryIds.length === 0 ? {} : { appliedMemoryIds }),
    occurredAt: (input.now ?? new Date()).toISOString(),
  };
  recordKnowledgeStoreEvent(storage, "knowledge.delivery.acknowledged", payload, payload);
  return { version: input.version, ruleSetDigest };
}

/** An applied rule's state where it was acknowledged: `absent` outside the set, `null` unknown. */
type AppliedRuleStanding = KnowledgeRuleState | "absent" | null;

/**
 * The applied rules to refuse, grouped by why: absent first, then each state not in force. A rule
 * of unknown state is not refused, and neither is one in force.
 */
function refusedAppliedRules(
  ruleIds: readonly string[],
  standings: readonly AppliedRuleStanding[],
): { standing: KnowledgeRuleState | "absent"; ruleIds: string[] }[] {
  const groups = new Map<KnowledgeRuleState | "absent", string[]>();
  for (const [index, ruleId] of ruleIds.entries()) {
    const standing = standings[index] ?? null;
    if (standing === null || (standing !== "absent" && knowledgeRuleInForce(standing))) continue;
    groups.set(standing, [...(groups.get(standing) ?? []), ruleId]);
  }
  return [...groups]
    .sort(([left], [right]) =>
      left === "absent" ? -1 : right === "absent" ? 1 : left < right ? -1 : 1,
    )
    .map(([standing, grouped]) => ({ standing, ruleIds: grouped }));
}

/** One clause of the refusal; `version` is null while the checkout's rules decide. */
function refusalClause(
  ruleIds: readonly string[],
  standing: KnowledgeRuleState | "absent",
  version: number | null,
): string {
  const subject = `${ruleIds.join(", ")} ${ruleIds.length === 1 ? "is" : "are"}`;
  if (standing === "absent")
    return `${subject} not in ${version === null ? "the rules this checkout delivers" : `version ${version}`}`;
  return `${subject} ${standing} ${version === null ? "in this checkout" : `at version ${version}`}`;
}

/** An applied rule's state in the store at `version`, as delivery would have read it then. */
async function storedRuleStanding(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
  version: number,
): Promise<AppliedRuleStanding> {
  const contentHash = ownerRuleHashAt(ledger, ruleId, version);
  if (contentHash === null) return "absent";
  const rule = await readStoredKnowledgeRule(
    storage,
    ruleId,
    contentHash,
    knowledgeItemHashAt(ledger, knowledgeRuleProfileItemId(ruleId), version),
  );
  return rule?.state ?? null;
}

/**
 * The content hash `itemId` had as an owner rule in the store at `version`, or null when it was
 * none then. Reads only that item's history and the one version that last changed it, so the cost
 * does not grow with the store's history.
 */
function ownerRuleHashAt(
  ledger: KnowledgeStoreLedger,
  itemId: string,
  version: number,
): string | null {
  let last: { version: number; contentHash: string | null } | undefined;
  for (const entry of ledger.history.get(itemId) ?? []) {
    if (entry.version > version) break;
    last = entry;
  }
  if (last === undefined || last.contentHash === null) return null;
  const change = ledger.versions[last.version - 1]?.itemChanges.find(
    (candidate) => candidate.itemId === itemId,
  );
  return change !== undefined && ownerKnowledgeKind(change.kind) ? last.contentHash : null;
}
