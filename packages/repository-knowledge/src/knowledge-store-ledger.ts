import { canonicalJson, sha256 } from "./integrity.js";

/**
 * ADR-0687: Lervo knowledge lives in the Lervo store, not the repository. The store is the fold of
 * its own events: every accepted write is an immutable version with a manifest of item content
 * hashes, and the content itself stays in CAS. Owner rules and corrections are the only items an
 * owner states; everything else is rebuildable and may be derived again.
 */
export type KnowledgeItemKind =
  | "owner_rule"
  | "learned_skill"
  | "catalog_entry"
  | "normalization_result"
  | "canonicalization_result"
  | "claim"
  | "relation"
  | "citation"
  | "document_proposal"
  | "lifecycle_baseline"
  /** A rule's lifecycle state and weight (rule lifecycle); schema 20 only, never an owner rule. */
  | "rule_profile"
  /** An agent's memory entry (ADR-0693); schema 21 only, never an owner rule. */
  | "agent_memory"
  /** The former repository path of one item convergence stored (ADR-0687); schema 21 only. */
  | "knowledge_path";

/**
 * A kind as the store reads it. From schema 21 a reader admits any kind of the schema's pattern, so
 * an item a later release wrote folds as an opaque item: it counts in the manifest digest, which
 * keeps the next write's digest true, and no reader of this release delivers or lists it
 * (ADR-0693). A writer publishes only a `KnowledgeItemKind`.
 */
export type KnowledgeReadItemKind = KnowledgeItemKind | (string & Record<never, never>);

export const KNOWLEDGE_ITEM_KINDS: readonly KnowledgeItemKind[] = [
  "owner_rule",
  "learned_skill",
  "catalog_entry",
  "normalization_result",
  "canonicalization_result",
  "claim",
  "relation",
  "citation",
  "document_proposal",
  "lifecycle_baseline",
  "rule_profile",
  "agent_memory",
  "knowledge_path",
];

/** Whether this release may write the kind; a kind only read from a later release is not. */
export function writableKnowledgeItemKind(kind: string): kind is KnowledgeItemKind {
  return (KNOWLEDGE_ITEM_KINDS as readonly string[]).includes(kind);
}

/** Only an owner statement changes these without conflict review; see the conflict rule. */
export function ownerKnowledgeKind(kind: KnowledgeReadItemKind): boolean {
  return kind === "owner_rule";
}

export type KnowledgeWriter = "local" | "hub";
export type KnowledgeChange = "added" | "changed" | "removed";

export interface KnowledgeItemChange {
  itemId: string;
  kind: KnowledgeReadItemKind;
  change: KnowledgeChange;
  /** The new content hash, or `null` when the item was removed. */
  contentHash: string | null;
}

export interface KnowledgeItem {
  itemId: string;
  kind: KnowledgeReadItemKind;
  contentHash: string;
}

export interface KnowledgeVersion {
  version: number;
  manifestDigest: string;
  baseVersion: number;
  requestId: string;
  writer: KnowledgeWriter;
  ruleSetDigest: string;
  itemChanges: KnowledgeItemChange[];
  publishedAt: string;
}

export interface KnowledgeConflict {
  itemId: string;
  publishedVersion: number;
  requestId: string;
  baseVersion: number;
  afterRequestIds: string[];
  /** The content the conflicting owner request proposed; `null` proposes removal. */
  proposedContentHash: string | null;
  recordedAt: string;
}

export interface KnowledgeAcknowledgement {
  sessionDigest: string;
  agentId: string;
  version: number;
  ruleSetDigest: string;
  appliedRuleIds: string[];
  acknowledgedAt: string;
}

/** The store events in the shape the fold reads; the store passes them in sequence order. */
export type KnowledgeStoreEvent =
  | {
      type: "knowledge.version.published";
      payload: Omit<KnowledgeVersion, "publishedAt"> & { occurredAt: string };
    }
  | {
      type: "knowledge.store.conflict.recorded";
      payload: Omit<KnowledgeConflict, "recordedAt" | "proposedContentHash"> & {
        proposedContentHash: string | null;
        occurredAt: string;
      };
    }
  | {
      type: "knowledge.store.conflict.resolved";
      payload: {
        itemId: string;
        chosenContentHash: string | null;
        discardedContentHash: string | null;
        version: number;
        occurredAt: string;
      };
    }
  | {
      type: "knowledge.delivery.acknowledged";
      payload: Omit<KnowledgeAcknowledgement, "acknowledgedAt"> & { occurredAt: string };
    }
  | {
      type: "knowledge.migration.recorded";
      payload: {
        repositoryId: string;
        planId: string;
        phase: KnowledgeMigrationPhase;
        itemCount: number;
        planDigest: string;
        storeVersion: number;
        restoredFromVersion?: number;
        checks?: { checkId: string; result: "passed" | "failed" }[];
        occurredAt: string;
      };
    };

export type KnowledgeAuthority = "repository" | "store";
export type KnowledgeMigrationPhase = "planned" | "applied" | "verified" | "restored";

/** One migration plan's record in the store: its document and every phase it reached. */
export interface KnowledgeStoreMigrationRecord {
  planId: string;
  repositoryId: string;
  planDigest: string;
  itemCount: number;
  /** Each recorded phase in order, with the store version it named and when. */
  phases: {
    phase: KnowledgeMigrationPhase;
    storeVersion: number;
    occurredAt: string;
    checks?: { checkId: string; result: "passed" | "failed" }[];
  }[];
}

export const KNOWLEDGE_STORE_LEDGER_EVENT_TYPES = [
  "knowledge.version.published",
  "knowledge.store.conflict.recorded",
  "knowledge.store.conflict.resolved",
  "knowledge.delivery.acknowledged",
  "knowledge.migration.recorded",
] as const;

export interface KnowledgeStoreLedger {
  /** The newest version, or 0 for a store with no accepted write. */
  version: number;
  manifestDigest: string;
  ruleSetDigest: string;
  items: ReadonlyMap<string, KnowledgeItem>;
  versions: readonly KnowledgeVersion[];
  /** Each item's content hash per version it changed in, oldest first; `null` marks removal. */
  history: ReadonlyMap<string, readonly { version: number; contentHash: string | null }[]>;
  /** The version each accepted request produced. */
  requestVersions: ReadonlyMap<string, number>;
  /** Open owner-against-owner conflicts by item. */
  conflicts: ReadonlyMap<string, readonly KnowledgeConflict[]>;
  /** The newest acknowledgement per session. */
  acknowledgements: ReadonlyMap<string, KnowledgeAcknowledgement>;
  /**
   * Who readers and writers use, per repository. Apply sets `store`; a restore sets `repository`
   * again. A repository that never migrated is absent and reads as `repository`.
   */
  authorities: ReadonlyMap<string, KnowledgeAuthority>;
  /** Every migration plan recorded in this store, by plan ID. */
  migrations: ReadonlyMap<string, KnowledgeStoreMigrationRecord>;
  /** Per repository, the plan whose apply set its current `store` authority. */
  appliedPlans: ReadonlyMap<string, string>;
}

/** A repository's authority; one that never migrated keeps writing and reading the repository. */
export function knowledgeAuthority(
  ledger: Pick<KnowledgeStoreLedger, "authorities">,
  repositoryId: string,
): KnowledgeAuthority {
  return ledger.authorities.get(repositoryId) ?? "repository";
}

/** The digest of a set of items: their sorted IDs, kinds, and content hashes. */
export function knowledgeManifestDigest(items: Iterable<KnowledgeItem>): string {
  const rows = [...items]
    .map((item) => [item.itemId, item.kind, item.contentHash])
    .sort((left, right) => (left[0]! < right[0]! ? -1 : left[0]! > right[0]! ? 1 : 0));
  return sha256(canonicalJson(rows));
}

/**
 * The digest of the owner rules alone. Acknowledgements and the consequential-action gate compare
 * this, so a version that changes only rebuildable items holds no session, and the same rule text
 * republished under a new version number is the same digest.
 */
export function knowledgeRuleSetDigest(items: Iterable<KnowledgeItem>): string {
  return knowledgeManifestDigest([...items].filter((item) => ownerKnowledgeKind(item.kind)));
}

export const EMPTY_KNOWLEDGE_MANIFEST_DIGEST = knowledgeManifestDigest([]);

/** The item of a learned skill: one per skill name, so a new version replaces the old. */
export function knowledgeSkillItemId(name: string): string {
  return `skill_${sha256(name).slice("sha256:".length, "sha256:".length + 24)}`;
}

/** The document proposal of one source, such as a freshness candidate (ADR-0687). */
export function knowledgeProposalItemId(sourceId: string): string {
  return `proposal_${sha256(sourceId).slice("sha256:".length, "sha256:".length + 24)}`;
}

/** The profile item of an owner rule: the same digest under the `profile_` prefix. */
export function knowledgeRuleProfileItemId(ruleId: string): string {
  return `profile_${ruleId.slice("rule_".length)}`;
}

/**
 * The digest of what delivery gives agents: the owner rules' text and their profiles, so a rule
 * going dormant, being retired, or changing weight asks for a new acknowledgement. The rule-set
 * digest keeps its meaning, the owner rules' text alone, because released readers read it; the
 * acknowledgement gate compares this one (rule lifecycle, "Acknowledgement").
 */
export function knowledgeDeliverySetDigest(items: Iterable<KnowledgeItem>): string {
  return knowledgeManifestDigest(
    [...items].filter((item) => item.kind === "owner_rule" || item.kind === "rule_profile"),
  );
}

/** Applies item changes to a set of items, returning the next set without changing the input. */
export function applyKnowledgeItemChanges(
  items: ReadonlyMap<string, KnowledgeItem>,
  changes: readonly KnowledgeItemChange[],
): Map<string, KnowledgeItem> {
  const next = new Map(items);
  applyKnowledgeItemChangesTo(next, changes);
  return next;
}

/**
 * Applies `changes` to `items` itself. A fold over every version owns its map and must not copy it
 * per version: that made each fold cost versions times items (pli_ba42d863).
 */
export function applyKnowledgeItemChangesTo(
  items: Map<string, KnowledgeItem>,
  changes: readonly KnowledgeItemChange[],
): void {
  for (const change of changes) {
    if (change.contentHash === null) items.delete(change.itemId);
    else
      items.set(change.itemId, {
        itemId: change.itemId,
        kind: change.kind,
        contentHash: change.contentHash,
      });
  }
}

/** The content hash an item had at a version; `null` when it did not exist then. */
export function knowledgeItemHashAt(
  ledger: Pick<KnowledgeStoreLedger, "history">,
  itemId: string,
  version: number,
): string | null {
  let hash: string | null = null;
  for (const entry of ledger.history.get(itemId) ?? []) {
    if (entry.version > version) break;
    hash = entry.contentHash;
  }
  return hash;
}

export function foldKnowledgeStore(events: readonly KnowledgeStoreEvent[]): KnowledgeStoreLedger {
  const items = new Map<string, KnowledgeItem>();
  const versions: KnowledgeVersion[] = [];
  const history = new Map<string, { version: number; contentHash: string | null }[]>();
  const requestVersions = new Map<string, number>();
  const conflicts = new Map<string, KnowledgeConflict[]>();
  const acknowledgements = new Map<string, KnowledgeAcknowledgement>();
  const authorities = new Map<string, KnowledgeAuthority>();
  const migrations = new Map<string, KnowledgeStoreMigrationRecord>();
  const appliedPlans = new Map<string, string>();
  for (const event of events) {
    switch (event.type) {
      case "knowledge.version.published": {
        const { occurredAt, ...rest } = event.payload;
        // Versions are dense and immutable; a replayed or out-of-order record is ignored.
        if (rest.version !== versions.length + 1 || requestVersions.has(rest.requestId)) break;
        applyKnowledgeItemChangesTo(items, rest.itemChanges);
        for (const change of rest.itemChanges) {
          const entries = history.get(change.itemId) ?? [];
          entries.push({ version: rest.version, contentHash: change.contentHash });
          history.set(change.itemId, entries);
        }
        versions.push({ ...rest, itemChanges: [...rest.itemChanges], publishedAt: occurredAt });
        requestVersions.set(rest.requestId, rest.version);
        break;
      }
      case "knowledge.store.conflict.recorded": {
        const { occurredAt, itemId, publishedVersion, requestId, baseVersion } = event.payload;
        const rest = {
          itemId,
          publishedVersion,
          requestId,
          baseVersion,
          afterRequestIds: event.payload.afterRequestIds,
          proposedContentHash: event.payload.proposedContentHash,
        };
        const open = conflicts.get(rest.itemId) ?? [];
        if (!open.some((conflict) => conflict.requestId === rest.requestId))
          open.push({
            ...rest,
            afterRequestIds: [...rest.afterRequestIds],
            recordedAt: occurredAt,
          });
        conflicts.set(rest.itemId, open);
        break;
      }
      case "knowledge.store.conflict.resolved":
        conflicts.delete(event.payload.itemId);
        break;
      case "knowledge.delivery.acknowledged": {
        const { occurredAt, ...rest } = event.payload;
        acknowledgements.set(rest.sessionDigest, {
          ...rest,
          appliedRuleIds: [...rest.appliedRuleIds],
          acknowledgedAt: occurredAt,
        });
        break;
      }
      case "knowledge.migration.recorded": {
        const { repositoryId, planId, phase } = event.payload;
        const record = migrations.get(planId) ?? {
          planId,
          repositoryId,
          planDigest: event.payload.planDigest,
          itemCount: event.payload.itemCount,
          phases: [],
        };
        record.phases.push({
          phase,
          storeVersion: event.payload.storeVersion,
          occurredAt: event.payload.occurredAt,
          ...(event.payload.checks === undefined ? {} : { checks: [...event.payload.checks] }),
        });
        migrations.set(planId, record);
        if (phase === "applied") {
          authorities.set(repositoryId, "store");
          appliedPlans.set(repositoryId, planId);
        } else if (phase === "restored") {
          authorities.set(repositoryId, "repository");
          appliedPlans.delete(repositoryId);
        }
        break;
      }
    }
  }
  return {
    version: versions.length,
    manifestDigest: knowledgeManifestDigest(items.values()),
    ruleSetDigest: knowledgeRuleSetDigest(items.values()),
    items,
    versions,
    history,
    requestVersions,
    conflicts,
    acknowledgements,
    authorities,
    migrations,
    appliedPlans,
  };
}
