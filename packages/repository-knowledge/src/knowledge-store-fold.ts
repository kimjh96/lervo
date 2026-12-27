import {
  applyKnowledgeItemChangesTo,
  knowledgeManifestDigest,
  knowledgeRuleSetDigest,
  type KnowledgeAcknowledgement,
  type KnowledgeAuthority,
  type KnowledgeConflict,
  type KnowledgeItem,
  type KnowledgeStoreEvent,
  type KnowledgeStoreLedger,
  type KnowledgeStoreMigrationRecord,
  type KnowledgeVersion,
  KNOWLEDGE_STORE_LEDGER_MODULE,
} from "./knowledge-store-ledger.js";

/**
 * The module files whose code decides what a fold holds: this one and the ledger rules it applies.
 * A fold kept beside a store is reused only by code that folds the same way. A bundle is known by a
 * digest of what these files hold (`knowledge-ledger-fold-rules.mjs` lists the same two); code that
 * runs from the files themselves is known by the files.
 */
export const KNOWLEDGE_STORE_FOLD_MODULES: readonly string[] = [
  KNOWLEDGE_STORE_LEDGER_MODULE,
  import.meta.url,
];

type HistoryEntry = { version: number; contentHash: string | null };

/** A ledger with nothing in it, with collections of its own so no two folds share one. */
function emptyLedger(): KnowledgeStoreLedger {
  return {
    version: 0,
    manifestDigest: knowledgeManifestDigest([]),
    ruleSetDigest: knowledgeRuleSetDigest([]),
    items: new Map(),
    versions: [],
    history: new Map(),
    requestVersions: new Map(),
    conflicts: new Map(),
    acknowledgements: new Map(),
    authorities: new Map(),
    migrations: new Map(),
    appliedPlans: new Map(),
  };
}

/**
 * One fold's working copy of the ledger it continues. It copies a collection only when an event
 * changes it, and a list or record inside one only the first time it changes, so the ledger it
 * started from stays as it was: a reader may still hold that ledger, since the store hands its
 * last fold to every read.
 */
class LedgerDraft {
  readonly #base: KnowledgeStoreLedger;
  /** Lists and records this fold made, which it may therefore change in place. */
  readonly #owned = new WeakSet<object>();
  #items: Map<string, KnowledgeItem> | undefined;
  #versions: KnowledgeVersion[] | undefined;
  #history: Map<string, readonly HistoryEntry[]> | undefined;
  #requestVersions: Map<string, number> | undefined;
  #conflicts: Map<string, readonly KnowledgeConflict[]> | undefined;
  #acknowledgements: Map<string, KnowledgeAcknowledgement> | undefined;
  #authorities: Map<string, KnowledgeAuthority> | undefined;
  #migrations: Map<string, KnowledgeStoreMigrationRecord> | undefined;
  #appliedPlans: Map<string, string> | undefined;

  constructor(base: KnowledgeStoreLedger) {
    this.#base = base;
  }

  apply(event: KnowledgeStoreEvent): void {
    switch (event.type) {
      case "knowledge.version.published": {
        const { occurredAt, ...rest } = event.payload;
        const versions = this.#versions ?? this.#base.versions;
        const requests = this.#requestVersions ?? this.#base.requestVersions;
        // Versions are dense and immutable; a replayed or out-of-order record is ignored.
        if (rest.version !== versions.length + 1 || requests.has(rest.requestId)) break;
        applyKnowledgeItemChangesTo((this.#items ??= new Map(this.#base.items)), rest.itemChanges);
        this.#history ??= new Map(this.#base.history);
        for (const change of rest.itemChanges)
          this.#append(this.#history, change.itemId, {
            version: rest.version,
            contentHash: change.contentHash,
          });
        (this.#versions ??= [...this.#base.versions]).push({
          ...rest,
          itemChanges: [...rest.itemChanges],
          publishedAt: occurredAt,
        });
        (this.#requestVersions ??= new Map(this.#base.requestVersions)).set(
          rest.requestId,
          rest.version,
        );
        break;
      }
      case "knowledge.store.conflict.recorded": {
        const { occurredAt, itemId, publishedVersion, requestId, baseVersion } = event.payload;
        const conflicts = this.#conflicts ?? this.#base.conflicts;
        if (conflicts.get(itemId)?.some((conflict) => conflict.requestId === requestId)) break;
        this.#append((this.#conflicts ??= new Map(this.#base.conflicts)), itemId, {
          itemId,
          publishedVersion,
          requestId,
          baseVersion,
          afterRequestIds: [...event.payload.afterRequestIds],
          proposedContentHash: event.payload.proposedContentHash,
          recordedAt: occurredAt,
        });
        break;
      }
      case "knowledge.store.conflict.resolved":
        (this.#conflicts ??= new Map(this.#base.conflicts)).delete(event.payload.itemId);
        break;
      case "knowledge.delivery.acknowledged": {
        const { occurredAt, ...rest } = event.payload;
        (this.#acknowledgements ??= new Map(this.#base.acknowledgements)).set(rest.sessionDigest, {
          ...rest,
          appliedRuleIds: [...rest.appliedRuleIds],
          acknowledgedAt: occurredAt,
        });
        break;
      }
      case "knowledge.migration.recorded":
        this.#recordMigration(event.payload);
        break;
    }
  }

  #recordMigration(
    payload: Extract<KnowledgeStoreEvent, { type: "knowledge.migration.recorded" }>["payload"],
  ): void {
    const { repositoryId, planId, phase } = payload;
    const migrations = (this.#migrations ??= new Map(this.#base.migrations));
    const current = migrations.get(planId);
    const record =
      current === undefined
        ? {
            planId,
            repositoryId,
            planDigest: payload.planDigest,
            itemCount: payload.itemCount,
            phases: [],
          }
        : this.#owned.has(current)
          ? current
          : { ...current, phases: [...current.phases] };
    this.#owned.add(record);
    record.phases.push({
      phase,
      storeVersion: payload.storeVersion,
      occurredAt: payload.occurredAt,
      ...(payload.checks === undefined ? {} : { checks: [...payload.checks] }),
    });
    migrations.set(planId, record);
    if (phase === "applied") {
      (this.#authorities ??= new Map(this.#base.authorities)).set(repositoryId, "store");
      (this.#appliedPlans ??= new Map(this.#base.appliedPlans)).set(repositoryId, planId);
    } else if (phase === "restored") {
      (this.#authorities ??= new Map(this.#base.authorities)).set(repositoryId, "repository");
      (this.#appliedPlans ??= new Map(this.#base.appliedPlans)).delete(repositoryId);
    }
  }

  /** Appends to the list under `key`, copying it first unless this fold made it. */
  #append<T>(map: Map<string, readonly T[]>, key: string, value: T): void {
    const current = map.get(key);
    if (current !== undefined && this.#owned.has(current)) {
      (current as T[]).push(value);
      return;
    }
    const next = [...(current ?? []), value];
    this.#owned.add(next);
    map.set(key, next);
  }

  ledger(): KnowledgeStoreLedger {
    const base = this.#base;
    const items = this.#items ?? base.items;
    const versions = this.#versions ?? base.versions;
    return {
      version: versions.length,
      // Only a change of items changes the digests, so a fold of acknowledgements alone reuses them.
      manifestDigest:
        this.#items === undefined ? base.manifestDigest : knowledgeManifestDigest(items.values()),
      ruleSetDigest:
        this.#items === undefined ? base.ruleSetDigest : knowledgeRuleSetDigest(items.values()),
      items,
      versions,
      history: this.#history ?? base.history,
      requestVersions: this.#requestVersions ?? base.requestVersions,
      conflicts: this.#conflicts ?? base.conflicts,
      acknowledgements: this.#acknowledgements ?? base.acknowledgements,
      authorities: this.#authorities ?? base.authorities,
      migrations: this.#migrations ?? base.migrations,
      appliedPlans: this.#appliedPlans ?? base.appliedPlans,
    };
  }
}

/** The store's ledger: the fold of its events in sequence order. */
export function foldKnowledgeStore(events: readonly KnowledgeStoreEvent[]): KnowledgeStoreLedger {
  return foldKnowledgeStoreOnto(emptyLedger(), events);
}

/**
 * Continues a fold: the ledger of the events `ledger` folded followed by `events`, the same as
 * folding them all from the start. `ledger` itself is left unchanged. A store reads only the events
 * after its last fold this way, so a read after a write costs that write, not the store's whole
 * history.
 */
export function foldKnowledgeStoreOnto(
  ledger: KnowledgeStoreLedger,
  events: readonly KnowledgeStoreEvent[],
): KnowledgeStoreLedger {
  if (events.length === 0) return ledger;
  const draft = new LedgerDraft(ledger);
  for (const event of events) draft.apply(event);
  return draft.ledger();
}
