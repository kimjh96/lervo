// ADR-0743, "Every rule records where it is enforced": stores a rule's enforcement profile as a new
// version of its `rule_profile` item, beside its scope, so the version is its evidence and the
// profile before it can be stated again. A rule's text never changes for it. Many rules' profiles
// are stored as one version, so the delivery set changes once and each session acknowledges once.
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
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { readKnowledgeRuleProfile, type KnowledgeRuleRestorer } from "./knowledge-rule-changes.js";
import { KnowledgeStoreError, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

/** One rule's decided points, or the reason it has none. */
export interface KnowledgeRuleEnforcementProfileInput {
  ruleId: string;
  points: KnowledgeRuleEnforcementPoint[];
  none: KnowledgeRuleUnenforcedReason | null;
  noMechanism: KnowledgeRuleEnforcementPointKind[];
}

export interface KnowledgeRuleEnforcementInput extends KnowledgeRuleEnforcementProfileInput {
  /** Who decided it: the owner at a terminal, or Lervo with the evidence it rests on. */
  decider: KnowledgeRuleRestorer;
  now?: Date;
}

export interface KnowledgeRuleEnforcementsInput {
  /** Each rule once; one decider and its evidence stand for all of them. */
  profiles: readonly KnowledgeRuleEnforcementProfileInput[];
  decider: KnowledgeRuleRestorer;
  now?: Date;
}

export interface KnowledgeRuleEnforcementsStored {
  /** The one version that holds every changed profile; null when none changed. */
  version: number | null;
  stored: { ruleId: string; enforcement: KnowledgeRuleEnforcement }[];
  /** Rules whose store already held the same profile for their current text. */
  unchanged: string[];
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
  const { decider, now, ...profile } = input;
  const result = await recordKnowledgeRuleEnforcements(storage, {
    profiles: [profile],
    decider,
    ...(now === undefined ? {} : { now }),
  });
  const [stored] = result.stored;
  return result.version === null || stored === undefined
    ? null
    : { version: result.version, enforcement: stored.enforcement };
}

/**
 * Stores every changed profile in one store version, or none of them: a rule the store does not
 * hold, a profile that is not one, or a rule named twice refuses the whole set.
 */
export async function recordKnowledgeRuleEnforcements(
  storage: KnowledgeStoreStorage,
  input: KnowledgeRuleEnforcementsInput,
): Promise<KnowledgeRuleEnforcementsStored> {
  const ruleIds = input.profiles.map((profile) => profile.ruleId);
  const twice = ruleIds.find((ruleId, index) => ruleIds.indexOf(ruleId) !== index);
  if (twice !== undefined)
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${twice} is named twice; no enforcement profile was stored.`,
    );
  const now = input.now ?? new Date();
  for (let attempt = 1; ; attempt += 1) {
    const written = await attemptEnforcements(storage, input, now);
    if (written !== "base_superseded") return written;
    if (attempt >= ATTEMPTS)
      throw new KnowledgeStoreError(
        "knowledge_write_raced",
        `The store changed under each of ${ATTEMPTS} attempts; no enforcement profile was stored for ${ruleIds.join(", ")}.`,
      );
  }
}

const sameProfile = (left: KnowledgeRuleEnforcement, right: KnowledgeRuleEnforcement) =>
  left.basedOn === right.basedOn &&
  canonicalJson([left.points, left.none, left.noMechanism]) ===
    canonicalJson([right.points, right.none, right.noMechanism]);

interface ProfileChange {
  ruleId: string;
  enforcement: KnowledgeRuleEnforcement;
  contentHash: string;
  bytes: Uint8Array;
}

/** The rule's new profile bytes, or null when the store already holds the same profile. */
async function profileChange(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  profile: KnowledgeRuleEnforcementProfileInput,
  decider: KnowledgeRuleRestorer,
  now: Date,
): Promise<ProfileChange | null> {
  const current = await readKnowledgeRuleProfile(storage, ledger, profile.ruleId);
  const enforcement: KnowledgeRuleEnforcement = {
    basedOn: current.basedOn,
    points: [...profile.points].sort((left, right) => (left.point < right.point ? -1 : 1)),
    none: profile.none,
    noMechanism: [...new Set(profile.noMechanism)].sort(),
    by: decider.by,
    evidenceRefs: decider.by === "lervo" ? [...decider.evidenceRefs] : [],
    decidedAt: now.toISOString(),
  };
  const problem = knowledgeRuleEnforcementProblem(enforcement);
  if (problem !== null)
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `Rule ${profile.ruleId}'s enforcement profile was not stored: ${problem}.`,
    );
  if (current.enforcement !== undefined && sameProfile(current.enforcement, enforcement))
    return null;
  const bytes = serializeKnowledgeRuleProfile({ ...current, enforcement });
  return { ruleId: profile.ruleId, enforcement, contentHash: sha256(bytes), bytes };
}

async function attemptEnforcements(
  storage: KnowledgeStoreStorage,
  input: KnowledgeRuleEnforcementsInput,
  now: Date,
): Promise<KnowledgeRuleEnforcementsStored | "base_superseded"> {
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      "This repository still holds its owner rules, so their enforcement is not in the store yet.",
    );
  const changes: ProfileChange[] = [];
  const unchanged: string[] = [];
  for (const profile of input.profiles) {
    const change = await profileChange(storage, ledger, profile, input.decider, now);
    if (change === null) unchanged.push(profile.ruleId);
    else changes.push(change);
  }
  if (changes.length === 0) return { version: null, stored: [], unchanged };
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ enforcement: changes.map((change) => change.contentHash), base: ledger.version })).slice(7, 31)}`,
      origin: input.decider.by,
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: changes.map((change) => ({
        itemId: knowledgeRuleProfileItemId(change.ruleId),
        kind: "rule_profile" as const,
        contentHash: change.contentHash,
      })),
    },
    contents: new Map(changes.map((change) => [change.contentHash, change.bytes])),
    writer: "local",
    now,
    whileStoreAuthority: true,
  });
  if (decision.outcome === "rejected" && decision.failureCode === "base_superseded")
    return "base_superseded";
  if (decision.outcome !== "publish" && decision.outcome !== "already_applied")
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `No enforcement profile was stored for ${changes.map((change) => change.ruleId).join(", ")} (${decision.outcome}).`,
    );
  return {
    version: decision.version,
    stored: changes.map(({ ruleId, enforcement }) => ({ ruleId, enforcement })),
    unchanged,
  };
}
