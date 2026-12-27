// Places an owner rule's scope where the rule is written (ADR-0732).
// Intake derives the rule it stores before it publishes it, and `lervo knowledge rules
// derive` derives a stored rule now. Both run the resident's derivation through a call their
// caller supplies, so a decision is the same wherever it runs, and when it is due is decided here
// for the resident's cycle too.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_RULE_UNSURE_RETRY_MS,
  knowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleScopeDue,
  knowledgeRuleScopeInputsDigest,
  ownerStatedKnowledgeRuleProfile,
  sha256,
  type KnowledgeRuleProfile,
  type KnowledgeRuleScopeReach,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  readKnowledgeRuleScopeState,
  writeKnowledgeRuleScopeChanges,
  type KnowledgeRuleScopeAttempt,
} from "./knowledge-rule-scope-attempts.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import {
  deriveKnowledgeRuleScope,
  type KnowledgeRuleScopeAsk,
} from "./knowledge-rule-scope-derive.js";
import {
  readKnowledgeRuleScopeRepository,
  type KnowledgeRuleScopeRepository,
} from "./knowledge-rule-scope-map.js";
import {
  knowledgeRuleScopeWrite,
  recordKnowledgeRuleScopes,
  type KnowledgeRuleScopeDropReason,
  type KnowledgeRuleScopeWrite,
} from "./knowledge-rule-scope-write.js";
import {
  KnowledgeStoreError,
  readKnowledgeContent,
  readKnowledgeStore,
} from "./knowledge-store.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

export type KnowledgeRuleScopeDueReason = NonNullable<ReturnType<typeof knowledgeRuleScopeDue>>;

/** Why a derivation is due at once, with no retry wait: the rule has no current decision. */
const DUE_AT_ONCE: ReadonlySet<KnowledgeRuleScopeDueReason> = new Set([
  "derive",
  "reach_scheme",
  "map_scheme",
  "action_scheme",
  "probe_scheme",
  "stale",
]);

/**
 * Whether a due derivation may run now. A rule with no current decision may. A retry waits 7 days
 * since the last attempt, because the repository's documents change most days and drawing a
 * judgment again on each change would wear its independent check down; a judgment is retried only
 * once its inputs changed. The host-private attempt record keeps a retry whose result changed
 * nothing from repeating.
 */
export function knowledgeRuleScopeRunsNow(input: {
  why: KnowledgeRuleScopeDueReason;
  rule: KnowledgeRuleProfile;
  profile: StoredKnowledgeRuleProfile;
  repository: KnowledgeRuleScopeRepository;
  attempt: KnowledgeRuleScopeAttempt | undefined;
  now: Date;
}): boolean {
  const { why, rule, profile } = input;
  if (DUE_AT_ONCE.has(why)) return true;
  const attempt = input.attempt?.contentHash === rule.contentHash ? input.attempt : undefined;
  const tried = [attempt?.at, profile.scopeDerivation?.decidedAt]
    .map((at) => (at === undefined ? 0 : Date.parse(at)))
    .reduce((latest, at) => Math.max(latest, at), 0);
  if (input.now.getTime() - tried < KNOWLEDGE_RULE_UNSURE_RETRY_MS) return false;
  if (why === "retry_transient" || why === "retry_unsearched") return true;
  const current = knowledgeRuleScopeInputsDigest({
    ruleContentHash: rule.contentHash,
    map: input.repository.map,
  });
  return (attempt?.inputsDigest ?? profile.scopeDerivation?.inputsDigest) !== current;
}

/**
 * Where a rule's scope stands after a placement. `placed`: a decision, derived or unsure, is ready
 * to store. `stated`: the text names its own scope, which no derivation replaces. `kept`: the rule
 * has a current decision, or its retry is not due yet. `not_placed`: no decision is stored, and
 * the resident derives the rule. Its reason is `no_answer` when a provider call gave none,
 * `search_failed` when Git could not search the repository for what a proposed scope leaves out,
 * `repository_unreadable` when Git could not list the repository for the owner's statement,
 * `rule_changed` when the rule's text changed or the rule left the store while it was derived,
 * `scope_taken_back` when its scope was taken back while it was derived, which stands, and
 * `not_applied` when intake could not store the rule with its decision.
 */
export type KnowledgeRuleScopeNotPlacedReason =
  | "no_answer"
  | "search_failed"
  | "repository_unreadable"
  | KnowledgeRuleScopeDropReason
  | "not_applied";

export type KnowledgeRuleScopePlacement =
  | { status: "placed"; write: KnowledgeRuleScopeWrite }
  | { status: "stated" }
  | { status: "kept"; due: KnowledgeRuleScopeDueReason | null }
  | { status: "not_placed"; reason: KnowledgeRuleScopeNotPlacedReason };

/** What a command prints and returns about a placement; never the rule's text or quotes. */
export interface KnowledgeRuleScopePlacementReport {
  status: KnowledgeRuleScopePlacement["status"];
  outcome?: "derived" | "unsure";
  reach?: KnowledgeRuleScopeReach;
  reasonIds?: string[];
}

export function knowledgeRuleScopePlacementReport(
  placement: KnowledgeRuleScopePlacement,
): KnowledgeRuleScopePlacementReport {
  if (placement.status === "not_placed")
    return { status: "not_placed", reasonIds: [placement.reason] };
  if (placement.status !== "placed") return { status: placement.status };
  const { derivation } = placement.write;
  return {
    status: "placed",
    outcome: derivation.outcome === "derived" ? "derived" : "unsure",
    ...(derivation.reach === undefined ? {} : { reach: derivation.reach }),
    reasonIds: derivation.reasonIds,
  };
}

async function storedProfile(
  storage: KnowledgeStoreStorage,
  ruleId: string,
): Promise<StoredKnowledgeRuleProfile | null> {
  const ledger = readKnowledgeStore(storage);
  if (ledger.items.get(ruleId)?.kind !== "owner_rule") return null;
  try {
    return await readKnowledgeRuleProfile(storage, ledger, ruleId);
  } catch (error) {
    if (error instanceof KnowledgeStoreError && error.code === "knowledge_rule_missing")
      return null;
    throw error;
  }
}

async function place(input: {
  rule: KnowledgeRuleProfile;
  repository: KnowledgeRuleScopeRepository;
  ask: KnowledgeRuleScopeAsk;
  now: Date;
}): Promise<KnowledgeRuleScopePlacement> {
  const step = await deriveKnowledgeRuleScope({
    rule: input.rule,
    repository: input.repository,
    ask: input.ask,
  });
  // A scope only narrows where the rule arrives, so a failed search never keeps the rule itself out.
  if (step.status === "awaiting_check" && step.searchFailure !== undefined)
    return { status: "not_placed", reason: "search_failed" };
  // A caller's call never defers its check, so only a proposal call without an answer stops here.
  if (step.status !== "decided") return { status: "not_placed", reason: "no_answer" };
  return { status: "placed", write: knowledgeRuleScopeWrite(input.rule, step.outcome, input.now) };
}

/**
 * Derives the scope of a rule text the owner is about to state, for the owner write to publish
 * with the text in one version. Only a text with no current decision is derived: a new text, a
 * decision under the old reach, or a stale one. The same text stated again keeps the decision it
 * has. A repository Git cannot read leaves the rule not placed, so the owner's words are still
 * stored. Null while the repository holds its owner rules, which have no derived scope.
 */
export async function placeKnowledgeRuleScopeAtWrite(input: {
  repositoryRoot: string;
  ruleId: string;
  text: string;
  ask: KnowledgeRuleScopeAsk;
  now: Date;
  readRepository?: (root: string) => Promise<KnowledgeRuleScopeRepository>;
}): Promise<KnowledgeRuleScopePlacement | null> {
  const rule = knowledgeRuleProfile(
    input.ruleId,
    input.text,
    sha256(new TextEncoder().encode(input.text)),
  );
  if (rule === null) return { status: "not_placed", reason: "rule_changed" };
  if (rule.scopeStated === true) return { status: "stated" };
  // The store is read and closed before any provider call, so no call holds it open.
  const previous = await withKnowledgeStoreAt(input.repositoryRoot, async (storage) =>
    knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) === "store"
      ? { profile: await storedProfile(storage, input.ruleId) }
      : null,
  );
  if (previous === null) return null;
  const profile = ownerStatedKnowledgeRuleProfile(rule, previous.profile).profile;
  const repository = await (input.readRepository ?? readKnowledgeRuleScopeRepository)(
    input.repositoryRoot,
  ).catch(() => null);
  if (repository === null) return { status: "not_placed", reason: "repository_unreadable" };
  const why = knowledgeRuleScopeDue(rule, profile, repository.trackedPaths);
  if (why === null || !DUE_AT_ONCE.has(why)) return { status: "kept", due: why };
  return place({ rule, repository, ask: input.ask, now: input.now });
}

/**
 * The profile as one no derivation has decided, when Lervo itself took its scope back. A scope the
 * owner took back stays the owner's decision, so it is due for no derivation until the text changes.
 */
function withoutScopeLervoTookBack(
  profile: StoredKnowledgeRuleProfile,
): StoredKnowledgeRuleProfile {
  const { scopeDerivation, ...undecided } = profile;
  return scopeDerivation?.outcome === "withdrawn" && scopeDerivation.by === "lervo"
    ? undecided
    : profile;
}

/**
 * `lervo knowledge rules derive <rule-id>`: derives a stored rule now, as the resident's next
 * cycle would, and publishes the decision. A rule the resident would not derive now is left as it
 * is, except one whose scope Lervo took back: this command is how it is decided again (ADR-0994).
 * The attempt is recorded where the resident keeps its own, so its cycle does not repeat it, and a
 * proposal the resident held for the rule is dropped for this newer judgment.
 */
export async function deriveKnowledgeRuleScopeNow(input: {
  repositoryRoot: string;
  ruleId: string;
  ask: KnowledgeRuleScopeAsk;
  now: Date;
  readRepository?: (root: string) => Promise<KnowledgeRuleScopeRepository>;
}): Promise<{ placement: KnowledgeRuleScopePlacement; version: number | null }> {
  const read = await withKnowledgeStoreAt(input.repositoryRoot, async (storage) => {
    const ledger = readKnowledgeStore(storage);
    if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
      throw new KnowledgeStoreError(
        "knowledge_rule_change_refused",
        "This repository still holds its owner rules, so their scope is not in the store yet.",
      );
    const item = ledger.items.get(input.ruleId);
    if (item?.kind !== "owner_rule")
      throw new KnowledgeStoreError(
        "knowledge_rule_missing",
        `The store has no owner rule ${input.ruleId}.`,
      );
    const text = new TextDecoder().decode(await readKnowledgeContent(storage, item.contentHash));
    const rule = knowledgeRuleProfile(input.ruleId, text, item.contentHash);
    if (rule === null)
      throw new KnowledgeStoreError(
        "knowledge_rule_missing",
        `Owner rule ${input.ruleId} has no title.`,
      );
    return {
      rule,
      profile: await readKnowledgeRuleProfile(storage, ledger, input.ruleId),
    };
  });
  const { rule } = read;
  const profile = withoutScopeLervoTookBack(read.profile);
  if (rule.scopeStated === true) return { placement: { status: "stated" }, version: null };
  const repository = await (input.readRepository ?? readKnowledgeRuleScopeRepository)(
    input.repositoryRoot,
  );
  const state = await readKnowledgeRuleScopeState(input.repositoryRoot);
  const why = knowledgeRuleScopeDue(rule, profile, repository.trackedPaths);
  if (
    why === null ||
    !knowledgeRuleScopeRunsNow({
      why,
      rule,
      profile,
      repository,
      attempt: state.attempts[rule.ruleId],
      now: input.now,
    })
  )
    return { placement: { status: "kept", due: why }, version: null };
  const placement = await place({ rule, repository, ask: input.ask, now: input.now });
  if (placement.status !== "placed") return { placement, version: null };
  const written = await withKnowledgeStoreAt(input.repositoryRoot, (storage) =>
    recordKnowledgeRuleScopes(
      storage,
      [{ ...placement.write, madeOver: read.profile.scopeDerivation }],
      input.now,
    ),
  );
  // A decision the store left out was never stored, so it is no attempt either.
  const left = written.dropped.find((each) => each.ruleId === rule.ruleId);
  if (left !== undefined)
    return { placement: { status: "not_placed", reason: left.reason }, version: null };
  // Only this rule's own entries change; whatever the resident wrote meanwhile stays.
  const changed = structuredClone(state);
  delete changed.held[rule.ruleId];
  const { inputsDigest } = placement.write.derivation;
  if (inputsDigest !== undefined)
    changed.attempts[rule.ruleId] = {
      contentHash: rule.contentHash,
      inputsDigest,
      at: input.now.toISOString(),
    };
  await writeKnowledgeRuleScopeChanges(input.repositoryRoot, state, changed, () =>
    withKnowledgeStoreAt(input.repositoryRoot, async (storage) => currentOwnerRuleIds(storage)),
  );
  return { placement, version: written.version };
}

/** The owner rules the store holds now, which the attempt record keeps entries for. */
export function currentOwnerRuleIds(storage: KnowledgeStoreStorage): Set<string> {
  return new Set(
    [...readKnowledgeStore(storage).items.values()]
      .filter((item) => item.kind === "owner_rule")
      .map((item) => item.itemId),
  );
}
