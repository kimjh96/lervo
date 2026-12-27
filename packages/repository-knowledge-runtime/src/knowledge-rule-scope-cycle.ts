// Rule lifecycle, "Deriving scope", in the knowledge resident. Every owner rule whose text names no
// scope and has no derivation for its current text is derived here: a rule capture just stored,
// one intake stored, and each rule stored before derivation existed. One path decides all of
// them, so a rule's scope never depends on how it entered.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  KNOWLEDGE_RULE_SCOPE_GONE,
  knowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleScopeDue,
  knowledgeRuleScopeInputsDigest,
  knowledgeRuleScopeInstructionsDigest,
  sha256,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import {
  readKnowledgeRuleScopeState,
  writeKnowledgeRuleScopeChanges,
  type KnowledgeRuleScopeState,
} from "./knowledge-rule-scope-attempts.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import {
  deriveKnowledgeRuleScope,
  type KnowledgeRuleScopeAsk,
} from "./knowledge-rule-scope-derive.js";
import { currentOwnerRuleIds, knowledgeRuleScopeRunsNow } from "./knowledge-rule-scope-place.js";
import {
  readKnowledgeRuleScopeRepository,
  type KnowledgeRuleScopeRepository,
} from "./knowledge-rule-scope-map.js";
import {
  knowledgeRuleScopeWrite,
  recordKnowledgeRuleScopes,
  type KnowledgeRuleScopeWrite,
} from "./knowledge-rule-scope-write.js";
import { OWNER_RULE_PLACEMENT_CALLS } from "./foreground-share.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { knowledgeStoreWritable } from "./knowledge-store-writability.js";

export const KNOWLEDGE_RULE_SCOPE_STAGE = "owner_rule_scope";
/** Rules derived per cycle, at most two provider calls each; the rest wait for the next cycle. */
const RULES_PER_CYCLE = 4;

export type KnowledgeRuleScopeCycleResult =
  | { status: "unavailable" | "idle" }
  | {
      status: "completed";
      /** Decisions this cycle published. */
      derived: number;
      unsure: number;
      /** Decisions that changed nothing the profile held, so no version carried them. */
      unchanged: number;
      /** Decisions the store left out: their rule changed or left it, or its scope was taken back. */
      dropped: number;
      /** Rules left for a later cycle: a call was deferred or failed, or the cycle was full. */
      waiting: number;
      version: number | null;
    };

/** The resident's call: governed by the delegation, the host admission, and the budget. */
function governedAsk(
  context: InstructionCaptureContext,
  rule: KnowledgeRuleProfile,
  head: string,
): KnowledgeRuleScopeAsk {
  return async ({ stage, systemPrompt, request, placement }) => {
    const key = sha256(canonicalJson([rule.ruleId, rule.contentHash, stage]));
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: stage === "derive" ? "rulescope" : "rulescopecheck",
        turnEventPrefix: "krsc",
        stage: KNOWLEDGE_RULE_SCOPE_STAGE,
        ...(placement === true ? { purpose: "owner_rule_placement" } : {}),
      },
      systemPrompt,
      catalogEntries: [],
      sourceRevision: head,
      request: async () => request,
    });
    if (call.status === "assessed")
      return {
        status: "answered",
        value: call.value,
        ...(call.source === undefined ? {} : { source: call.source }),
      };
    if (call.status === "deferred")
      return call.attempted === true
        ? { status: "deferred", attempted: true }
        : { status: "deferred" };
    return { status: "failed" };
  };
}

interface DueRule {
  rule: KnowledgeRuleProfile;
  /** `held`: a proposal from an earlier call waits for its check, which this cycle runs first. */
  why: NonNullable<ReturnType<typeof knowledgeRuleScopeDue>> | "held";
  /** The rule's stored scope names files that are gone, a held proposal or not. */
  stale: boolean;
  /** When the search a held proposal's check needs last failed, or null (ADR-1010). */
  searchFailedAt: string | null;
  /**
   * The owner's statement of this text was applied without a scope and no derivation has decided
   * it, so its calls are made outside the foreground share while it has placement calls left
   * (ADR-0733).
   */
  placement: boolean;
}

const placementCallsSpent = (state: KnowledgeRuleScopeState, rule: KnowledgeRuleProfile) =>
  state.placements[rule.ruleId]?.contentHash === rule.contentHash
    ? state.placements[rule.ruleId]!.calls
    : 0;

/**
 * Marks each call of a rule being placed while its text has placement calls left, and counts
 * each call that was made, so one text never gets more than two calls outside the share.
 */
function placementAsk(
  ask: KnowledgeRuleScopeAsk,
  state: KnowledgeRuleScopeState,
  rule: KnowledgeRuleProfile,
): KnowledgeRuleScopeAsk {
  return async (call) => {
    const spent = placementCallsSpent(state, rule);
    if (spent >= OWNER_RULE_PLACEMENT_CALLS) return ask(call);
    const count = () =>
      (state.placements[rule.ruleId] = { contentHash: rule.contentHash, calls: spent + 1 });
    let answer: Awaited<ReturnType<KnowledgeRuleScopeAsk>>;
    try {
      answer = await ask({ ...call, placement: true });
    } catch (error) {
      // A call that threw may have run, so it counts.
      count();
      throw error;
    }
    if (answer.status !== "deferred" || answer.attempted === true) count();
    return answer;
  };
}

/** Sorts a rule with no failed search before every rule that has one. */
const NEVER_FAILED = new Date(0).toISOString();

const ORDER = {
  held: 0,
  stale: 1,
  derive: 2,
  reach_scheme: 3,
  map_scheme: 4,
  action_scheme: 5,
  probe_scheme: 6,
  retry_unsearched: 7,
  retry_on_inputs: 8,
  retry_transient: 9,
} as const;

/**
 * The rules a derivation is due for: rule texts being placed first (ADR-0733), then a held
 * proposal's check, then stale scopes, then rules never derived, then decisions made under the old
 * `repository` reach (ADR-0729), then unsure ones on the old map (ADR-0739), then derived scopes
 * that name actions under their old meaning (ADR-0856), then scopes of paths decided without the
 * search of what they leave out (ADR-1010), then retries.
 * No rule goes first by what it says: derivation judges meaning, so it cannot know which rule is
 * about language before it judges it.
 * A retry runs only when its attempt record allows: a passing failure or a scope whose proposal
 * named nothing to search for after 7 days, a judgment after 7 days and only once its inputs
 * changed. The record keeps a retry whose result changed nothing from repeating.
 * A held proposal whose search failed goes last, so it never keeps another rule from its turn, and
 * the one tried longest ago goes first among them, so each is tried again.
 */
async function dueRules(
  store: KnowledgeStoreStorage,
  repository: KnowledgeRuleScopeRepository,
  state: KnowledgeRuleScopeState,
  now: Date,
): Promise<{ due: DueRule[]; dropped: boolean }> {
  const { attempts } = state;
  let dropped = false;
  const ledger = readKnowledgeStore(store);
  if (knowledgeAuthority(ledger, store.manifest.projectId) !== "store") return { due: [], dropped };
  const due: DueRule[] = [];
  const items = [...ledger.items.values()]
    .filter((item) => item.kind === "owner_rule")
    .sort((left, right) => (left.itemId < right.itemId ? -1 : 1));
  for (const item of items) {
    const text = new TextDecoder().decode(await readKnowledgeContent(store, item.contentHash));
    const rule = knowledgeRuleProfile(item.itemId, text, item.contentHash);
    if (rule === null) continue;
    const profile = await readKnowledgeRuleProfile(store, ledger, item.itemId);
    const why = knowledgeRuleScopeDue(rule, profile, repository.trackedPaths);
    // Only a text the owner's statement marked, never derived: not a stale scope or an old rule.
    const marked = state.placements[rule.ruleId]?.contentHash === rule.contentHash;
    const placement =
      marked &&
      why === "derive" &&
      profile.scopeDerivation?.basedOn !== rule.contentHash &&
      placementCallsSpent(state, rule) < OWNER_RULE_PLACEMENT_CALLS;
    const held = state.held[rule.ruleId];
    // A held proposal counts only for the text and instructions it was made on; its check reads the
    // current map, so a commit that changes the map keeps it.
    if (held !== undefined) {
      if (
        why !== null &&
        held.contentHash === rule.contentHash &&
        held.instructionsDigest === knowledgeRuleScopeInstructionsDigest()
      ) {
        due.push({
          rule,
          why: "held",
          stale: why === "stale",
          placement,
          searchFailedAt: held.searchFailed === true ? held.at : null,
        });
        continue;
      }
      delete state.held[rule.ruleId];
      dropped = true;
    }
    if (
      why === null ||
      !knowledgeRuleScopeRunsNow({
        why,
        rule,
        profile,
        repository,
        attempt: attempts[rule.ruleId],
        now,
      })
    )
      continue;
    due.push({ rule, why, stale: why === "stale", placement, searchFailedAt: null });
  }
  // A text being placed goes first because the owner just stated it, not because of what it says.
  due.sort(
    (left, right) =>
      Date.parse(left.searchFailedAt ?? NEVER_FAILED) -
        Date.parse(right.searchFailedAt ?? NEVER_FAILED) ||
      Number(right.placement) - Number(left.placement) ||
      ORDER[left.why] - ORDER[right.why],
  );
  return { due, dropped };
}

/** A stale scope until it is derived again: the rule applies where its text says, with a notice. */
function staleFallback(
  rule: KnowledgeRuleProfile,
  repository: KnowledgeRuleScopeRepository,
  now: Date,
): KnowledgeRuleScopeWrite {
  return knowledgeRuleScopeWrite(
    rule,
    {
      decision: { outcome: "unsure", reasonIds: [KNOWLEDGE_RULE_SCOPE_GONE] },
      evidenceRefs: [],
      answeredBy: [],
      inputsDigest: knowledgeRuleScopeInputsDigest({
        ruleContentHash: rule.contentHash,
        map: repository.map,
      }),
    },
    now,
  );
}

/**
 * One resident cycle of scope derivation. Its decisions are published in one store version, and a
 * decision that changes nothing publishes none. A deferred call stops the cycle, and a failed one
 * leaves its rule for the next, so a rule is never stored as derived without its check. A stale
 * scope not derived again this cycle falls back to the scope its text names.
 */
export async function runKnowledgeRuleScopeCycle(
  context: InstructionCaptureContext,
  options: {
    openStore?: (root: string) => Promise<KnowledgeStoreStorage>;
    readRepository?: (root: string) => Promise<KnowledgeRuleScopeRepository>;
    /** The provider call; the resident's governed one unless a test supplies another. */
    ask?: (rule: KnowledgeRuleProfile, head: string) => KnowledgeRuleScopeAsk;
  } = {},
): Promise<KnowledgeRuleScopeCycleResult> {
  const root = context.storage.paths.repositoryRoot;
  const store = await (options.openStore ?? openKnowledgeStoreStorage)(root);
  try {
    if (!knowledgeStoreWritable(store)) return { status: "unavailable" };
    const now = context.now();
    const repository = await (options.readRepository ?? readKnowledgeRuleScopeRepository)(root);
    const state = await readKnowledgeRuleScopeState(root);
    // What this cycle read; it writes back only what it changed (writeKnowledgeRuleScopeChanges).
    const base = structuredClone(state);
    const storeRules = async () => currentOwnerRuleIds(store);
    const { due, dropped } = await dueRules(store, repository, state, now);
    if (due.length === 0) {
      if (dropped) await writeKnowledgeRuleScopeChanges(root, base, state, storeRules);
      return { status: "idle" };
    }
    let written: Awaited<ReturnType<typeof recordKnowledgeRuleScopes>> | null;
    const writes = new Map<string, KnowledgeRuleScopeWrite>();
    let searchFailure: Error | undefined;
    try {
      let tried = 0;
      for (const { rule, why, placement } of due) {
        if (tried === RULES_PER_CYCLE) break;
        tried += 1;
        const ask = (options.ask ?? ((each, head) => governedAsk(context, each, head)))(
          rule,
          repository.head,
        );
        const step = await deriveKnowledgeRuleScope({
          rule,
          repository,
          ask: placement ? placementAsk(ask, state, rule) : ask,
          ...(why === "held" ? { heldProposal: state.held[rule.ruleId]! } : {}),
        });
        if (step.status === "waiting") break;
        if (step.status === "awaiting_check") {
          // The proposal's call is spent; keep it, so the next call runs only its check.
          state.held[rule.ruleId] = {
            contentHash: rule.contentHash,
            instructionsDigest: knowledgeRuleScopeInstructionsDigest(),
            ...step.proposal,
            ...(step.searchFailure === undefined ? {} : { searchFailed: true as const }),
            at: now.toISOString(),
          };
          if (step.searchFailure === undefined) break;
          // The failure is this rule's; it is reported once the other rules had their turn.
          searchFailure ??= step.searchFailure;
          continue;
        }
        delete state.held[rule.ruleId];
        writes.set(rule.ruleId, knowledgeRuleScopeWrite(rule, step.outcome, now));
        state.attempts[rule.ruleId] = {
          contentHash: rule.contentHash,
          inputsDigest: step.outcome.inputsDigest,
          at: now.toISOString(),
        };
      }
      for (const { rule, stale } of due)
        if (stale && !writes.has(rule.ruleId))
          writes.set(rule.ruleId, staleFallback(rule, repository, now));
      written =
        writes.size === 0
          ? null
          : await recordKnowledgeRuleScopes(store, [...writes.values()], now);
    } catch (error) {
      // Nothing was stored, but placement calls were spent: keep their count (ADR-0733).
      await writeKnowledgeRuleScopeChanges(
        root,
        base,
        { ...base, placements: state.placements },
        storeRules,
      );
      throw error;
    }
    await writeKnowledgeRuleScopeChanges(root, base, state, storeRules);
    // The proposal is kept, so the next cycle searches again without another proposal call.
    if (searchFailure !== undefined) throw searchFailure;
    const stored = [...writes.values()].filter((write) => written?.ruleIds.includes(write.ruleId));
    const derivedCount = stored.filter((write) => write.derivation.outcome === "derived").length;
    return {
      status: "completed",
      derived: derivedCount,
      unsure: stored.length - derivedCount,
      unchanged: writes.size - stored.length - (written?.dropped.length ?? 0),
      dropped: written?.dropped.length ?? 0,
      waiting: due.length - writes.size,
      version: written?.version ?? null,
    };
  } finally {
    await store.close();
  }
}
