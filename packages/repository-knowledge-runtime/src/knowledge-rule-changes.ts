// Rule lifecycle changes in the store (ADR-0687, rule lifecycle): a decided change becomes a new
// version of the rule's `rule_profile` item, and the event that names that version and its
// evidence is recorded in the same write. The rule's own text never changes, and
// `lervo knowledge rules restore` undoes any change.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  currentKnowledgeRuleProfile,
  decideKnowledgeRuleChange,
  knowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  parseKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
  sha256,
  unverifiedKnowledgeRuleViolations,
  type KnowledgeRuleChangeDecision,
  type KnowledgeRuleChangeRequest,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  KnowledgeStoreError,
  readKnowledgeContent,
  readKnowledgeStore,
  writeKnowledge,
  type KnowledgeVersionEvent,
} from "./knowledge-store.js";

const RULE_CHANGE_TYPES = ["knowledge.rule.state_changed", "knowledge.rule.weight_changed"];
const PAGE = 500;

/**
 * The rule's current profile: its stored one, reconciled with the rule's current text, or what
 * that text's frontmatter says when none is stored.
 */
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
  const bytes = await readKnowledgeContent(storage, rule.contentHash);
  const fromText = knowledgeRuleProfile(ruleId, new TextDecoder().decode(bytes), rule.contentHash);
  if (fromText === null)
    throw new KnowledgeStoreError("knowledge_rule_missing", `Owner rule ${ruleId} has no title.`);
  const item = ledger.items.get(knowledgeRuleProfileItemId(ruleId));
  const stored =
    item === undefined
      ? null
      : parseKnowledgeRuleProfile(await readKnowledgeContent(storage, item.contentHash));
  return currentKnowledgeRuleProfile(fromText, stored);
}

/** The `state_changed` or `weight_changed` event a decided change records with its version. */
function ruleChangeEvent(
  storage: KnowledgeStoreStorage,
  ruleId: string,
  version: number,
  current: StoredKnowledgeRuleProfile,
  next: StoredKnowledgeRuleProfile,
  request: KnowledgeRuleChangeRequest,
): KnowledgeVersionEvent {
  const common = {
    projectId: storage.manifest.projectId,
    ruleId,
    version,
    by: request.by,
    reason: request.reason,
    evidenceRefs: [...request.evidenceRefs],
  };
  return request.kind === "state"
    ? {
        type: "knowledge.rule.state_changed",
        payload: {
          ...common,
          fromState: current.state,
          toState: request.toState,
          supersededBy: next.supersededBy,
        },
      }
    : {
        type: "knowledge.rule.weight_changed",
        payload: { ...common, fromWeight: current.weight, toWeight: request.toWeight },
      };
}

/** The ID of the rule change event a version recorded for this rule, or null. */
function recordedRuleChange(
  storage: KnowledgeStoreStorage,
  ruleId: string,
  version: number,
): string | null {
  let afterSeq = 0;
  for (;;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: RULE_CHANGE_TYPES });
    const found = page.find((event) => {
      const payload = event.payload as { ruleId?: unknown; version?: unknown };
      return payload.ruleId === ruleId && payload.version === version;
    });
    if (found !== undefined) return found.eventId;
    if (page.length < PAGE) return null;
    afterSeq = page.at(-1)!.seq;
  }
}

/** Refuses a raise whose violations are not this rule's, observed in the last 30 days. */
function requireVerifiedViolations(
  storage: KnowledgeStoreStorage,
  ruleId: string,
  request: KnowledgeRuleChangeRequest,
  now: Date,
): void {
  if (request.kind !== "weight" || request.by !== "lervo" || request.reason !== "violations")
    return;
  const unverified = unverifiedKnowledgeRuleViolations(
    ruleId,
    request.evidenceRefs,
    (eventId) => storage.events.get(eventId),
    now,
  );
  if (unverified.length > 0)
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${ruleId} cannot change that way: violations_unverified (${unverified.join(", ")}).`,
    );
}

/**
 * Decides and stores one change to a rule's state or weight, with its event. A refused change
 * stores nothing and says why. Only a store that holds the rules can change them; while the
 * repository holds them, its rule files are changed as before.
 */
export async function changeKnowledgeRule(
  storage: KnowledgeStoreStorage,
  input: { ruleId: string; request: KnowledgeRuleChangeRequest; now?: Date },
): Promise<{ version: number; eventId: string; profile: StoredKnowledgeRuleProfile }> {
  const now = input.now ?? new Date();
  const request = { ...input.request, evidenceRefs: [...new Set(input.request.evidenceRefs)] };
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      "This repository still holds its owner rules, so their lifecycle is not in the store yet.",
    );
  const current = await readKnowledgeRuleProfile(storage, ledger, input.ruleId);
  const decision: KnowledgeRuleChangeDecision = decideKnowledgeRuleChange(current, request);
  if (decision.outcome === "refused")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId} cannot change that way: ${decision.refusal}.`,
    );
  requireVerifiedViolations(storage, input.ruleId, request, now);
  const next: StoredKnowledgeRuleProfile = { ...current, ...decision.next };
  const bytes = serializeKnowledgeRuleProfile(next);
  const contentHash = sha256(bytes);
  const written = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ ruleId: input.ruleId, base: ledger.version, request })).slice(7, 31)}`,
      origin: request.by,
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [
        { itemId: knowledgeRuleProfileItemId(input.ruleId), kind: "rule_profile", contentHash },
      ],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
    now,
    withVersion: (version) => [
      ruleChangeEvent(storage, input.ruleId, version, current, next, request),
    ],
  });
  if (written.outcome !== "publish" && written.outcome !== "already_applied")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId}'s change was not stored (${written.outcome}).`,
    );
  // A retry of an applied change finds the event its version recorded and records no other.
  const eventId = recordedRuleChange(storage, input.ruleId, written.version);
  if (eventId === null)
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${input.ruleId}'s version ${written.version} has no change event.`,
    );
  return { version: written.version, eventId, profile: next };
}

/**
 * Who restores a rule. The owner's own terminal restores as the owner, whose statement is the
 * evidence. An agent session restores as Lervo and names its evidence, such as the event or the
 * digest of the owner turn that asked for it, so an agent's action is never recorded as the owner's.
 */
export type KnowledgeRuleRestorer =
  { by: "owner" } | { by: "lervo"; evidenceRefs: readonly string[] };

/** `lervo knowledge rules restore`: returns a rule to `active`, its text unchanged. */
export function restoreKnowledgeRule(
  storage: KnowledgeStoreStorage,
  input: { ruleId: string; restorer: KnowledgeRuleRestorer; now?: Date },
) {
  return changeKnowledgeRule(storage, {
    ruleId: input.ruleId,
    request: {
      kind: "state",
      toState: "active",
      reason: "restored",
      by: input.restorer.by,
      evidenceRefs: input.restorer.by === "lervo" ? input.restorer.evidenceRefs : [],
    },
    ...(input.now === undefined ? {} : { now: input.now }),
  });
}
