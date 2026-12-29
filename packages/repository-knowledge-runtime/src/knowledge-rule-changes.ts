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
  withEndedParts,
  withReplacedParts,
  type KnowledgeRuleChangeDecision,
  type KnowledgeRuleChangeRequest,
  type KnowledgeRuleLifecycle,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  KnowledgeStoreError,
  readKnowledgeContent,
  readKnowledgeStore,
  recordMissingKnowledgeVersionEvent,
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

/** `profile` after a decided change; the lifecycle alone says which parts are left. */
function changedProfile(
  profile: StoredKnowledgeRuleProfile,
  next: KnowledgeRuleLifecycle,
): StoredKnowledgeRuleProfile {
  const { replacedParts = [], endedParts = [], ...lifecycle } = next;
  return withEndedParts(withReplacedParts({ ...profile, ...lifecycle }, replacedParts), endedParts);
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

/** One write request per rule, base version, and change, so a retry is the same request. */
function ruleChangeRequestId(
  ruleId: string,
  baseVersion: number,
  request: KnowledgeRuleChangeRequest,
): string {
  return `kwr_${sha256(canonicalJson({ ruleId, base: baseVersion, request })).slice(7, 31)}`;
}

/** The rule profile a version wrote, or null when it wrote none or removed it. */
async function profileAt(
  storage: KnowledgeStoreStorage,
  entry: { contentHash: string | null } | undefined,
): Promise<StoredKnowledgeRuleProfile | null> {
  if (entry === undefined || entry.contentHash === null) return null;
  return parseKnowledgeRuleProfile(await readKnowledgeContent(storage, entry.contentHash));
}

/**
 * A retry of a change the rule's newest profile version already made: that version's event, with
 * a missing one recorded exactly once, and nothing else written. A change is this retry when that
 * version came from this same request and applying it to the profile before that version gives
 * the newest profile, byte for byte.
 */
async function settledKnowledgeRuleChange(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
  request: KnowledgeRuleChangeRequest,
  now: Date,
): Promise<{ version: number; eventId: string; profile: StoredKnowledgeRuleProfile } | null> {
  const history = ledger.history.get(knowledgeRuleProfileItemId(ruleId)) ?? [];
  const newest = history.at(-1);
  const profile = await profileAt(storage, newest);
  if (newest === undefined || profile === null) return null;
  const version = ledger.versions.find((entry) => entry.version === newest.version);
  if (version?.requestId !== ruleChangeRequestId(ruleId, version?.baseVersion ?? -1, request))
    return null;
  const rule = ledger.items.get(ruleId);
  if (rule === undefined || rule.contentHash !== profile.basedOn) return null;
  const text = new TextDecoder().decode(await readKnowledgeContent(storage, rule.contentHash));
  const fromText = knowledgeRuleProfile(ruleId, text, rule.contentHash);
  if (fromText === null) return null;
  const before = currentKnowledgeRuleProfile(fromText, await profileAt(storage, history.at(-2)));
  const decision = decideKnowledgeRuleChange(before, request);
  if (decision.outcome === "refused") return null;
  const made = serializeKnowledgeRuleProfile(changedProfile(before, decision.next));
  if (sha256(made) !== newest.contentHash) return null;
  const eventId =
    recordedRuleChange(storage, ruleId, newest.version) ??
    recordMissingKnowledgeVersionEvent(
      storage,
      ruleChangeEvent(storage, ruleId, newest.version, before, profile, request),
      now,
    );
  return { version: newest.version, eventId, profile };
}

/** How often a change is decided again when another write changed the profile under it. */
const PROFILE_ATTEMPTS = 3;

/**
 * Decides and stores one change to a rule's state or weight, with its event. A refused change
 * stores nothing and says why. Only a store that holds the rules can change them; while the
 * repository holds them, its rule files are changed as before. A change whose profile another
 * write changed first is decided again on the new profile.
 */
export async function changeKnowledgeRule(
  storage: KnowledgeStoreStorage,
  input: { ruleId: string; request: KnowledgeRuleChangeRequest; now?: Date },
): Promise<{ version: number; eventId: string; profile: StoredKnowledgeRuleProfile }> {
  const now = input.now ?? new Date();
  const request = { ...input.request, evidenceRefs: [...new Set(input.request.evidenceRefs)] };
  for (let attempt = 1; ; attempt += 1) {
    const changed = await attemptKnowledgeRuleChange(storage, input.ruleId, request, now);
    if (changed !== "base_superseded") return changed;
    if (attempt >= PROFILE_ATTEMPTS)
      throw new KnowledgeStoreError(
        "knowledge_write_raced",
        `Rule ${input.ruleId}'s profile changed under each of ${PROFILE_ATTEMPTS} attempts; the change was not stored.`,
      );
  }
}

async function attemptKnowledgeRuleChange(
  storage: KnowledgeStoreStorage,
  ruleId: string,
  request: KnowledgeRuleChangeRequest,
  now: Date,
): Promise<
  { version: number; eventId: string; profile: StoredKnowledgeRuleProfile } | "base_superseded"
> {
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      "This repository still holds its owner rules, so their lifecycle is not in the store yet.",
    );
  requireVerifiedViolations(storage, ruleId, request, now);
  const settled = await settledKnowledgeRuleChange(storage, ledger, ruleId, request, now);
  if (settled !== null) return settled;
  const current = await readKnowledgeRuleProfile(storage, ledger, ruleId);
  const decision: KnowledgeRuleChangeDecision = decideKnowledgeRuleChange(current, request);
  if (decision.outcome === "refused")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${ruleId} cannot change that way: ${decision.refusal}.`,
    );
  const next = changedProfile(current, decision.next);
  const bytes = serializeKnowledgeRuleProfile(next);
  const contentHash = sha256(bytes);
  const written = await writeKnowledge(storage, {
    request: {
      requestId: ruleChangeRequestId(ruleId, ledger.version, request),
      origin: request.by,
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [{ itemId: knowledgeRuleProfileItemId(ruleId), kind: "rule_profile", contentHash }],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
    now,
    whileStoreAuthority: true,
    withVersion: (version) => [ruleChangeEvent(storage, ruleId, version, current, next, request)],
  });
  if (written.outcome === "rejected" && written.failureCode === "base_superseded")
    return "base_superseded";
  if (written.outcome !== "publish" && written.outcome !== "already_applied")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${ruleId}'s change was not stored (${written.outcome}).`,
    );
  // A retry of an applied change finds the event its version recorded and records no other.
  const eventId = recordedRuleChange(storage, ruleId, written.version);
  if (eventId === null)
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${ruleId}'s version ${written.version} has no change event.`,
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

/**
 * `lervo knowledge rules restore`: returns a rule to `active`, its text unchanged. A rule already
 * active takes back the sentences later rules replaced.
 */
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
