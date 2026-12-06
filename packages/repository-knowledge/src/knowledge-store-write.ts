import {
  applyKnowledgeItemChanges,
  knowledgeItemHashAt,
  knowledgeManifestDigest,
  knowledgeRuleSetDigest,
  ownerKnowledgeKind,
  writableKnowledgeItemKind,
  type KnowledgeItemChange,
  type KnowledgeItemKind,
  type KnowledgeStoreLedger,
  type KnowledgeWriter,
} from "./knowledge-store-ledger.js";

/** `owner` is an owner statement captured by intake; `lervo` is a derived write. */
export type KnowledgeWriteOrigin = "owner" | "lervo";

export interface KnowledgeWriteRequest {
  requestId: string;
  origin: KnowledgeWriteOrigin;
  /** The version the request's author read. */
  baseVersion: number;
  /**
   * The same host's earlier requests the writer has not yet replicated back. Under a Hub the
   * replica's version lags the host's own writes; this causal chain keeps an owner's second
   * correction from conflicting with the first.
   */
  afterRequestIds: readonly string[];
  changes: readonly { itemId: string; kind: KnowledgeItemKind; contentHash: string | null }[];
}

export type KnowledgeWriteDecision =
  | { outcome: "already_applied"; version: number }
  | {
      outcome: "publish";
      version: number;
      baseVersion: number;
      manifestDigest: string;
      ruleSetDigest: string;
      itemChanges: KnowledgeItemChange[];
      writer: KnowledgeWriter;
      /**
       * Owner against owner: this later statement replaces each of these items' published text,
       * which stays in history (owner, 2026-11-30). Empty when nothing conflicted.
       */
      supersededOwnerItems: { itemId: string; discardedContentHash: string | null }[];
    }
  /**
   * A derived write whose owner text changed since its base, or any write whose rule profile or
   * agent memory changed since its base; its author decides again on the current version.
   */
  | { outcome: "rejected"; failureCode: "base_superseded"; itemIds: string[] }
  | { outcome: "rejected"; failureCode: "request_invalid"; detail: string }
  /** Nothing would change: every item already has the requested content. */
  | { outcome: "unchanged"; version: number };

/**
 * The hash each item has at the request's effective base: `baseVersion`, then every version the
 * request's own predecessors produced. A predecessor that was not accepted (still held, or a
 * conflict) contributes nothing.
 */
function effectiveBaseHash(
  ledger: KnowledgeStoreLedger,
  request: KnowledgeWriteRequest,
  itemId: string,
): string | null {
  let hash = knowledgeItemHashAt(ledger, itemId, request.baseVersion);
  const predecessorVersions = request.afterRequestIds
    .map((requestId) => ledger.requestVersions.get(requestId))
    .filter((version): version is number => version !== undefined && version > request.baseVersion)
    .sort((left, right) => left - right);
  for (const version of predecessorVersions) {
    const change = ledger.versions[version - 1]!.itemChanges.find((item) => item.itemId === itemId);
    if (change !== undefined) hash = change.contentHash;
  }
  return hash;
}

function invalid(request: KnowledgeWriteRequest, ledger: KnowledgeStoreLedger): string | null {
  if (!Number.isInteger(request.baseVersion) || request.baseVersion < 0)
    return "baseVersion is a non-negative integer.";
  if (request.baseVersion > ledger.version)
    return `baseVersion ${request.baseVersion} is newer than the store (${ledger.version}).`;
  if (request.changes.length === 0) return "A write changes at least one item.";
  const ids = new Set(request.changes.map((change) => change.itemId));
  if (ids.size !== request.changes.length) return "A write names each item once.";
  for (const change of request.changes) {
    // A reader admits a later release's kinds; a writer publishes only the kinds it knows.
    if (!writableKnowledgeItemKind(change.kind))
      return `Item ${change.itemId} has kind ${String(change.kind)}, which this release does not write.`;
    const existing = ledger.items.get(change.itemId);
    if (existing !== undefined && existing.kind !== change.kind)
      return `Item ${change.itemId} is a ${existing.kind}, not a ${change.kind}.`;
  }
  return null;
}

/** Kinds whose writes are decided on the content their author read, whatever their origin. */
const decidedOnBase = (kind: KnowledgeItemKind): boolean =>
  kind === "rule_profile" || kind === "agent_memory";

/**
 * ADR-0687's conflict rule. A request conflicts on an item when the item's current hash differs
 * from its hash at the effective base. Rebuildable items apply in the order the writer receives
 * requests; rule profiles and agent memory are decided on their base. A derived (`lervo`) write
 * never overrides or conflicts with an owner statement: it is rejected and derived again. When two owner requests disagree, the later one in receipt order is
 * in effect at once, and the text it replaces is reported so the owner can be told after the fact
 * (owner, 2026-11-30). Wall-clock time orders nothing.
 */
export function decideKnowledgeWrite(
  ledger: KnowledgeStoreLedger,
  request: KnowledgeWriteRequest,
  writer: KnowledgeWriter,
): KnowledgeWriteDecision {
  const applied = ledger.requestVersions.get(request.requestId);
  if (applied !== undefined) return { outcome: "already_applied", version: applied };
  const problem = invalid(request, ledger);
  if (problem !== null)
    return { outcome: "rejected", failureCode: "request_invalid", detail: problem };

  const ownerConflicts: string[] = [];
  for (const change of request.changes) {
    if (!ownerKnowledgeKind(change.kind)) continue;
    const current = ledger.items.get(change.itemId)?.contentHash ?? null;
    if (current !== effectiveBaseHash(ledger, request, change.itemId))
      ownerConflicts.push(change.itemId);
  }
  if (ownerConflicts.length > 0 && request.origin !== "owner")
    return { outcome: "rejected", failureCode: "base_superseded", itemIds: ownerConflicts };
  // A rule's profile is decided on the profile its author read. One changed since then, by the
  // owner or by Lervo, is decided again on the new one, so no write replaces a state change it
  // never saw and a transition never lands without its event (rule lifecycle). An agent's memory
  // is decided the same way: one session's text never replaces another's it did not read, and its
  // author keeps both (ADR-0726 decision 5).
  const baseConflicts = request.changes
    .filter(
      (change) =>
        decidedOnBase(change.kind) &&
        (ledger.items.get(change.itemId)?.contentHash ?? null) !==
          effectiveBaseHash(ledger, request, change.itemId),
    )
    .map((change) => change.itemId);
  if (baseConflicts.length > 0)
    return { outcome: "rejected", failureCode: "base_superseded", itemIds: baseConflicts };

  const itemChanges: KnowledgeItemChange[] = [];
  for (const change of request.changes) {
    const current = ledger.items.get(change.itemId)?.contentHash ?? null;
    if (current === change.contentHash) continue;
    itemChanges.push({
      itemId: change.itemId,
      kind: change.kind,
      change: current === null ? "added" : change.contentHash === null ? "removed" : "changed",
      contentHash: change.contentHash,
    });
  }
  if (itemChanges.length === 0) return { outcome: "unchanged", version: ledger.version };
  const supersededOwnerItems = itemChanges
    .filter((change) => ownerConflicts.includes(change.itemId))
    .map((change) => ({
      itemId: change.itemId,
      discardedContentHash: ledger.items.get(change.itemId)?.contentHash ?? null,
    }));
  const next = applyKnowledgeItemChanges(ledger.items, itemChanges);
  return {
    outcome: "publish",
    version: ledger.version + 1,
    baseVersion: request.baseVersion,
    manifestDigest: knowledgeManifestDigest(next.values()),
    ruleSetDigest: knowledgeRuleSetDigest(next.values()),
    itemChanges,
    writer,
    supersededOwnerItems,
  };
}
