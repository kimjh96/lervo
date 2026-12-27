// Stores scope decisions (rule lifecycle, "Deriving scope"): each becomes a new version of the
// rule's `rule_profile` item, with the decision's record in it, so the version is its evidence and
// `lervo knowledge rules restore <rule-id> --scope` takes it back. A rule's text never changes.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_RULE_SCOPE_SCHEMES,
  canonicalJson,
  knowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  serializeKnowledgeRuleProfile,
  sha256,
  type KnowledgeRuleProfile,
  type KnowledgeRuleScope,
  type KnowledgeRuleScopeDerivation,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { readKnowledgeRuleProfile, type KnowledgeRuleRestorer } from "./knowledge-rule-changes.js";
import type { KnowledgeRuleScopeOutcome } from "./knowledge-rule-scope-derive.js";
import {
  KnowledgeStoreError,
  readKnowledgeContent,
  readKnowledgeStore,
  writeKnowledge,
} from "./knowledge-store.js";

export interface KnowledgeRuleScopeWrite {
  ruleId: string;
  /** The rule's scope from now on: the derived one, or what its text names. */
  scope: KnowledgeRuleScope;
  documents: string[];
  derivation: KnowledgeRuleScopeDerivation;
  /** The decision the rule had when this one was derived; a take-back is replaced only over it. */
  madeOver?: KnowledgeRuleScopeDerivation | undefined;
}

/**
 * Whether the rule's scope was taken back after this decision was derived. A derivation takes as
 * long as its provider calls, and whoever took the scope back meanwhile decided later, so the
 * take-back stands: only a derivation that began from that very take-back replaces it (ADR-0994).
 */
export function knowledgeRuleScopeTakenBackSince(
  current: StoredKnowledgeRuleProfile | null,
  write: KnowledgeRuleScopeWrite,
): boolean {
  const before = current?.scopeDerivation;
  return (
    before?.outcome === "withdrawn" &&
    before.basedOn === write.derivation.basedOn &&
    write.derivation.outcome !== "withdrawn" &&
    (write.madeOver === undefined || canonicalJson(before) !== canonicalJson(write.madeOver))
  );
}

/**
 * A derivation's outcome as the write that stores it, wherever it ran: the resident's cycle,
 * intake, or `lervo knowledge rules derive`. One builder, so a decision reads the same from each.
 */
export function knowledgeRuleScopeWrite(
  rule: KnowledgeRuleProfile,
  derived: KnowledgeRuleScopeOutcome,
  now: Date,
): KnowledgeRuleScopeWrite {
  const { decision } = derived;
  const record = {
    basedOn: rule.contentHash,
    ...KNOWLEDGE_RULE_SCOPE_SCHEMES,
    evidenceRefs: derived.evidenceRefs,
    answeredBy: derived.answeredBy,
    inputsDigest: derived.inputsDigest,
    by: "lervo" as const,
    decidedAt: now.toISOString(),
  };
  return decision.outcome === "derived"
    ? {
        ruleId: rule.ruleId,
        scope: decision.scope,
        documents: decision.documents,
        derivation: {
          ...record,
          outcome: "derived",
          reach: decision.reach,
          reasonIds: [],
          grounds: decision.grounds,
          ...(derived.leftOutUnsearched === true ? { leftOutUnsearched: true as const } : {}),
        },
      }
    : {
        // Unsure keeps what the rule's text names: no narrower scope, so every action.
        ruleId: rule.ruleId,
        scope: rule.scope,
        documents: [],
        derivation: { ...record, outcome: "unsure", reasonIds: decision.reasonIds, grounds: [] },
      };
}

/**
 * Whether a decision changes nothing delivery reads or the notice says: the same scope, documents,
 * outcome, reasons, reach, and conversation language for the same text. A decision under the new reaches
 * (ADR-0729), on a map that lists each area's files, or after the search of what a scope leaves
 * out (ADR-1010) always differs from one made before them,
 * so a re-derivation is stored and is not due at once again. A version for it would only ask every session to
 * acknowledge again, so none is published (Bora's review of #1060, B2). The owner taking back a
 * scope Lervo took back does change something: the decision is the owner's from then on. Lervo
 * taking back what the owner did changes nothing (ADR-0994).
 */
function unchanged(current: StoredKnowledgeRuleProfile, write: KnowledgeRuleScopeWrite): boolean {
  const before = current.scopeDerivation;
  return (
    before !== undefined &&
    before.basedOn === write.derivation.basedOn &&
    (before.by === write.derivation.by || before.by === "owner") &&
    before.outcome === write.derivation.outcome &&
    before.reachScheme === write.derivation.reachScheme &&
    before.mapScheme === write.derivation.mapScheme &&
    before.actionScheme === write.derivation.actionScheme &&
    before.probeScheme === write.derivation.probeScheme &&
    before.leftOutUnsearched === write.derivation.leftOutUnsearched &&
    before.reach === write.derivation.reach &&
    canonicalJson(languageGrounds(before)) === canonicalJson(languageGrounds(write.derivation)) &&
    canonicalJson(before.reasonIds) === canonicalJson(write.derivation.reasonIds) &&
    canonicalJson(current.scope) === canonicalJson(write.scope) &&
    canonicalJson(current.documents ?? []) === canonicalJson(write.documents)
  );
}

const languageGrounds = (derivation: KnowledgeRuleScopeDerivation) =>
  derivation.grounds.filter((ground) => ground.target.startsWith("language:"));

/** How often a batch is decided again when another write changed the store under it. */
const ATTEMPTS = 3;

/** What a batch of scope decisions did to the store. */
export interface KnowledgeRuleScopeRecord {
  /** The version that stored the decisions; null when none changed what the store holds. */
  version: number | null;
  /** The rules whose decision that version stored. */
  ruleIds: string[];
  /** The rules whose decision was left out, and why. Nothing was decided for them. */
  dropped: { ruleId: string; reason: KnowledgeRuleScopeDropReason }[];
}

/**
 * `rule_changed`: the rule's text changed since the decision was derived, or the rule left the
 * store; it is derived again on its current text. `scope_taken_back`: its scope was taken back
 * since then, and that take-back stands.
 */
export type KnowledgeRuleScopeDropReason = "rule_changed" | "scope_taken_back";

/**
 * Publishes the decisions in one version, so sessions acknowledge one change rather than one per
 * rule. A decision whose rule text changed since it was derived, whose rule left the store, or whose
 * scope was taken back meanwhile is dropped, with the reason. One that changes nothing is stored already, so no
 * version carries it. A caller tells the two apart, so it never reports a dropped one as stored.
 */
export async function recordKnowledgeRuleScopes(
  storage: KnowledgeStoreStorage,
  writes: readonly KnowledgeRuleScopeWrite[],
  now: Date,
): Promise<KnowledgeRuleScopeRecord> {
  for (let attempt = 1; ; attempt += 1) {
    const written = await attemptScopes(storage, writes, now);
    if (written !== "base_superseded") return written;
    if (attempt >= ATTEMPTS)
      throw new KnowledgeStoreError(
        "knowledge_write_raced",
        `The store changed under each of ${ATTEMPTS} attempts; the rule scopes were not stored and are derived again.`,
      );
  }
}

async function attemptScopes(
  storage: KnowledgeStoreStorage,
  writes: readonly KnowledgeRuleScopeWrite[],
  now: Date,
): Promise<KnowledgeRuleScopeRecord | "base_superseded"> {
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      "This repository still holds its owner rules, so their scope is not in the store yet.",
    );
  const changes: { ruleId: string; bytes: Uint8Array }[] = [];
  const dropped: KnowledgeRuleScopeRecord["dropped"] = [];
  for (const write of writes) {
    let current: StoredKnowledgeRuleProfile;
    try {
      current = await readKnowledgeRuleProfile(storage, ledger, write.ruleId);
    } catch (error) {
      if (!(error instanceof KnowledgeStoreError && error.code === "knowledge_rule_missing"))
        throw error;
      dropped.push({ ruleId: write.ruleId, reason: "rule_changed" });
      continue;
    }
    if (current.basedOn !== write.derivation.basedOn) {
      dropped.push({ ruleId: write.ruleId, reason: "rule_changed" });
      continue;
    }
    if (knowledgeRuleScopeTakenBackSince(current, write)) {
      dropped.push({ ruleId: write.ruleId, reason: "scope_taken_back" });
      continue;
    }
    if (unchanged(current, write)) continue;
    const next: StoredKnowledgeRuleProfile = {
      ...current,
      scope: write.scope,
      documents: write.documents,
      scopeDerivation: write.derivation,
    };
    const bytes = serializeKnowledgeRuleProfile(next);
    // A retry of a batch the store already holds writes nothing again.
    if (ledger.items.get(knowledgeRuleProfileItemId(write.ruleId))?.contentHash === sha256(bytes))
      continue;
    changes.push({ ruleId: write.ruleId, bytes });
  }
  if (changes.length === 0) return { version: null, ruleIds: [], dropped };
  const hashed = changes.map((change) => ({ ...change, contentHash: sha256(change.bytes) }));
  const origins = new Set(writes.map((write) => write.derivation.by));
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ scopes: hashed.map((change) => change.contentHash), base: ledger.version })).slice(7, 31)}`,
      origin: origins.has("owner") ? "owner" : "lervo",
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: hashed.map((change) => ({
        itemId: knowledgeRuleProfileItemId(change.ruleId),
        kind: "rule_profile" as const,
        contentHash: change.contentHash,
      })),
    },
    contents: new Map(hashed.map((change) => [change.contentHash, change.bytes])),
    writer: "local",
    now,
    whileStoreAuthority: true,
  });
  if (decision.outcome === "rejected" && decision.failureCode === "base_superseded")
    return "base_superseded";
  if (decision.outcome !== "publish" && decision.outcome !== "already_applied")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `The rule scopes were not stored (${decision.outcome}).`,
    );
  return {
    version: decision.version,
    ruleIds: changes.map((change) => change.ruleId),
    dropped,
  };
}

/**
 * `lervo knowledge rules restore <rule-id> --scope`: takes a derived scope back. The rule returns
 * to the scope its text names, repository-wide when it names none, without the documents, and
 * the resident does not derive its current text again. Recorded as the owner's or Lervo's as a
 * restore is; one Lervo recorded ends with `lervo knowledge rules derive` (ADR-0994).
 */
export async function withdrawKnowledgeRuleScope(
  storage: KnowledgeStoreStorage,
  input: { ruleId: string; restorer: KnowledgeRuleRestorer; now?: Date },
): Promise<{ version: number } | null> {
  const now = input.now ?? new Date();
  const ledger = readKnowledgeStore(storage);
  const item = ledger.items.get(input.ruleId);
  if (item === undefined || item.kind !== "owner_rule")
    throw new KnowledgeStoreError(
      "knowledge_rule_missing",
      `The store has no owner rule ${input.ruleId}.`,
    );
  const text = new TextDecoder().decode(await readKnowledgeContent(storage, item.contentHash));
  const rule = knowledgeRuleProfile(input.ruleId, text, item.contentHash);
  const current = await readKnowledgeRuleProfile(storage, ledger, input.ruleId);
  if (rule === null || current.scopeDerivation?.basedOn !== item.contentHash)
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId} has no derived scope to take back.`,
    );
  const written = await recordKnowledgeRuleScopes(
    storage,
    [
      {
        ruleId: input.ruleId,
        scope: rule.scope,
        documents: [],
        derivation: {
          basedOn: item.contentHash,
          outcome: "withdrawn",
          reasonIds: ["restored"],
          grounds: [],
          evidenceRefs: input.restorer.by === "lervo" ? [...input.restorer.evidenceRefs] : [],
          by: input.restorer.by,
          decidedAt: now.toISOString(),
        },
      },
    ],
    now,
  );
  return written.version === null ? null : { version: written.version };
}
