// The import step of apply (migration.md "Apply"): each planned item becomes a store item in
// versions of at most 256 changes. An owner rule arrives with its lifecycle profile and a
// `knowledge.rule.state_changed` event (`reason: imported`) in the same version, unless the store
// already keeps a profile for it. Request IDs come from the plan, so applying it again is a no-op.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_STORE_MIGRATION_BATCH,
  knowledgeStoreMigrationRequestId,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  ownerStatedKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
  sha256,
  type KnowledgeItemKind,
  type KnowledgeStoreMigrationPlan,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import {
  KnowledgeStoreError,
  readKnowledgeStore,
  writeKnowledge,
  type KnowledgeVersionEvent,
} from "./knowledge-store.js";

interface ImportChange {
  itemId: string;
  kind: KnowledgeItemKind;
  contentHash: string;
  bytes: Uint8Array;
}

/** One item with what must publish in the same version: its profile and its event. */
interface ImportGroup {
  changes: ImportChange[];
  event: ((version: number) => KnowledgeVersionEvent) | null;
}

/**
 * The changes a planned item may need, read from the plan alone: an owner rule may bring its
 * profile. Batches are cut by this weight, never by what the store already holds, so a batch keeps
 * the same items and request ID when an interrupted apply runs again. Cut by the store instead, a
 * profile written by batch 0 would shrink batch 0 on the rerun, and the items that moved into it
 * would sit behind a request the store already applied and never be written (Orin, #918).
 */
function plannedWeight(kind: KnowledgeItemKind): number {
  return kind === "owner_rule" ? 2 : 1;
}

function ruleGroup(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  rule: ImportChange,
  planDigest: string,
): ImportGroup {
  const text = new TextDecoder("utf8").decode(rule.bytes);
  const profile = knowledgeRuleProfile(rule.itemId, text, rule.contentHash);
  // A rule whose lifecycle the store already keeps, or that has no title to profile, keeps that.
  if (profile === null || ledger.items.has(knowledgeRuleProfileItemId(rule.itemId)))
    return { changes: [rule], event: null };
  const stated = ownerStatedKnowledgeRuleProfile(profile, null);
  const bytes = serializeKnowledgeRuleProfile(stated.profile);
  return {
    changes: [
      rule,
      {
        itemId: knowledgeRuleProfileItemId(rule.itemId),
        kind: "rule_profile",
        contentHash: sha256(bytes),
        bytes,
      },
    ],
    event: (version) => ({
      type: "knowledge.rule.state_changed",
      payload: {
        projectId: storage.manifest.projectId,
        ruleId: rule.itemId,
        version,
        fromState: null,
        toState: stated.profile.state,
        by: "lervo",
        reason: "imported",
        supersededBy: null,
        // The plan document names where the rule came from and its history.
        evidenceRefs: [planDigest],
      },
    }),
  };
}

function batches(
  groups: readonly ImportGroup[],
  plan: KnowledgeStoreMigrationPlan,
): ImportGroup[][] {
  const result: ImportGroup[][] = [];
  let current: ImportGroup[] = [];
  let size = 0;
  for (const [index, group] of groups.entries()) {
    const weight = plannedWeight(plan.items[index]!.kind);
    if (size + weight > KNOWLEDGE_STORE_MIGRATION_BATCH && current.length > 0) {
      result.push(current);
      current = [];
      size = 0;
    }
    current.push(group);
    size += weight;
  }
  if (current.length > 0) result.push(current);
  return result;
}

/**
 * Imports every planned item and returns the store version after the last one. A batch the store
 * already published, or whose items it already holds, publishes nothing again.
 */
export async function importKnowledgeStoreMigrationPlan(
  storage: KnowledgeStoreStorage,
  input: {
    plan: KnowledgeStoreMigrationPlan;
    planDigest: string;
    contents: ReadonlyMap<string, Uint8Array>;
    now: Date;
  },
): Promise<number> {
  const ledger = readKnowledgeStore(storage);
  const groups = input.plan.items.map((item): ImportGroup => {
    const bytes = input.contents.get(item.contentHash);
    if (bytes === undefined)
      throw new KnowledgeStoreError(
        "knowledge_content_missing",
        `The plan's bytes for ${item.itemId} are not available.`,
      );
    const change = { itemId: item.itemId, kind: item.kind, contentHash: item.contentHash, bytes };
    return item.kind === "owner_rule"
      ? ruleGroup(storage, ledger, change, input.planDigest)
      : { changes: [change], event: null };
  });
  for (const [index, batch] of batches(groups, input.plan).entries()) {
    const changes = batch.flatMap((group) => group.changes);
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: knowledgeStoreMigrationRequestId(input.plan.planId, index),
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: changes.map(({ itemId, kind, contentHash }) => ({ itemId, kind, contentHash })),
      },
      contents: new Map(changes.map((change) => [change.contentHash, change.bytes])),
      writer: "local",
      now: input.now,
      withVersion: (version) =>
        batch.flatMap((group) => (group.event === null ? [] : [group.event(version)])),
    });
    if (decision.outcome === "rejected")
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `Import batch ${index} of ${input.plan.planId} was refused (${decision.failureCode}).`,
      );
  }
  return readKnowledgeStore(storage).version;
}
