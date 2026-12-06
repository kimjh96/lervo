// Rule lifecycle, "Deriving scope", in the knowledge resident. Every owner rule whose text names no
// scope and has no derivation for its current text is derived here: a rule capture just stored,
// one intake stored, and each rule stored before derivation existed. One path decides all of
// them, so a rule's scope never depends on how it entered.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  KNOWLEDGE_RULE_SCOPE_GONE,
  KNOWLEDGE_RULE_UNSURE_RETRY_MS,
  knowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleScopeDue,
  knowledgeRuleScopeInputsDigest,
  sha256,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import {
  readKnowledgeRuleScopeState,
  writeKnowledgeRuleScopeState,
  type KnowledgeRuleScopeState,
} from "./knowledge-rule-scope-attempts.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import {
  deriveKnowledgeRuleScope,
  type KnowledgeRuleScopeAsk,
  type KnowledgeRuleScopeOutcome,
} from "./knowledge-rule-scope-derive.js";
import {
  readKnowledgeRuleScopeRepository,
  type KnowledgeRuleScopeRepository,
} from "./knowledge-rule-scope-map.js";
import {
  recordKnowledgeRuleScopes,
  type KnowledgeRuleScopeWrite,
} from "./knowledge-rule-scope-write.js";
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
  return async ({ stage, systemPrompt, request }) => {
    const key = sha256(canonicalJson([rule.ruleId, rule.contentHash, stage]));
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: stage === "derive" ? "rulescope" : "rulescopecheck",
        turnEventPrefix: "krsc",
        stage: KNOWLEDGE_RULE_SCOPE_STAGE,
      },
      systemPrompt,
      catalogEntries: [],
      sourceRevision: head,
      request: async () => request,
    });
    return call.status === "assessed" ? { status: "answered", value: call.value } : call;
  };
}

interface DueRule {
  rule: KnowledgeRuleProfile;
  /** `held`: a proposal from an earlier call waits for its check, which this cycle runs first. */
  why: NonNullable<ReturnType<typeof knowledgeRuleScopeDue>> | "held";
}

const ORDER = {
  held: 0,
  stale: 1,
  derive: 2,
  reach_scheme: 3,
  retry_on_inputs: 4,
  retry_transient: 5,
} as const;

/**
 * The rules a derivation is due for: a held proposal's check first, then stale scopes, then rules
 * never derived, then decisions made under the old `repository` reach (ADR-0729), then retries.
 * No rule goes first by what it says: derivation judges meaning, so it cannot know which rule is
 * about language before it judges it.
 * A retry runs only when its attempt record allows: a passing failure after 7 days, a judgment
 * after 7 days and only once its inputs changed. The record keeps a retry whose result changed
 * nothing from repeating.
 */
async function dueRules(
  store: KnowledgeStoreStorage,
  repository: KnowledgeRuleScopeRepository,
  state: KnowledgeRuleScopeState,
  now: Date,
): Promise<{ due: DueRule[]; ruleIds: Set<string>; dropped: boolean }> {
  const { attempts } = state;
  let dropped = false;
  const ledger = readKnowledgeStore(store);
  const ruleIds = new Set<string>();
  if (knowledgeAuthority(ledger, store.manifest.projectId) !== "store")
    return { due: [], ruleIds, dropped };
  const due: DueRule[] = [];
  const items = [...ledger.items.values()]
    .filter((item) => item.kind === "owner_rule")
    .sort((left, right) => (left.itemId < right.itemId ? -1 : 1));
  for (const item of items) {
    ruleIds.add(item.itemId);
    const text = new TextDecoder().decode(await readKnowledgeContent(store, item.contentHash));
    const rule = knowledgeRuleProfile(item.itemId, text, item.contentHash);
    if (rule === null) continue;
    const profile = await readKnowledgeRuleProfile(store, ledger, item.itemId);
    const why = knowledgeRuleScopeDue(rule, profile, repository.trackedPaths);
    const held = state.held[rule.ruleId];
    // A held proposal counts only for the text and inputs it was made on; otherwise it is dropped.
    if (held !== undefined) {
      const current = knowledgeRuleScopeInputsDigest({
        ruleContentHash: rule.contentHash,
        map: repository.map,
      });
      if (why !== null && held.contentHash === rule.contentHash && held.inputsDigest === current) {
        due.push({ rule, why: "held" });
        continue;
      }
      delete state.held[rule.ruleId];
      dropped = true;
    }
    if (why === null) continue;
    const attempt =
      attempts[rule.ruleId]?.contentHash === rule.contentHash ? attempts[rule.ruleId] : undefined;
    const tried = [attempt?.at, profile.scopeDerivation?.decidedAt]
      .map((at) => (at === undefined ? 0 : Date.parse(at)))
      .reduce((latest, at) => Math.max(latest, at), 0);
    // Any retry waits 7 days since the last attempt: the repository's documents change most days,
    // and drawing a judgment again on each change would wear its independent check down.
    const waited = now.getTime() - tried >= KNOWLEDGE_RULE_UNSURE_RETRY_MS;
    if ((why === "retry_transient" || why === "retry_on_inputs") && !waited) continue;
    if (why === "retry_on_inputs") {
      const current = knowledgeRuleScopeInputsDigest({
        ruleContentHash: rule.contentHash,
        map: repository.map,
      });
      if ((attempt?.inputsDigest ?? profile.scopeDerivation?.inputsDigest) === current) continue;
    }
    due.push({ rule, why });
  }
  due.sort((left, right) => ORDER[left.why] - ORDER[right.why]);
  return { due, ruleIds, dropped };
}

function scopeWrite(
  rule: KnowledgeRuleProfile,
  derived: KnowledgeRuleScopeOutcome,
  now: Date,
): KnowledgeRuleScopeWrite {
  const { decision } = derived;
  const record = {
    basedOn: rule.contentHash,
    reachScheme: 2 as const,
    evidenceRefs: derived.evidenceRefs,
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

/** A stale scope until it is derived again: the rule applies where its text says, with a notice. */
function staleFallback(
  rule: KnowledgeRuleProfile,
  repository: KnowledgeRuleScopeRepository,
  now: Date,
): KnowledgeRuleScopeWrite {
  return scopeWrite(
    rule,
    {
      decision: { outcome: "unsure", reasonIds: [KNOWLEDGE_RULE_SCOPE_GONE] },
      evidenceRefs: [],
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
    const { due, ruleIds, dropped } = await dueRules(store, repository, state, now);
    if (due.length === 0) {
      if (dropped) await writeKnowledgeRuleScopeState(root, state, ruleIds);
      return { status: "idle" };
    }
    const writes = new Map<string, KnowledgeRuleScopeWrite>();
    for (const { rule, why } of due.slice(0, RULES_PER_CYCLE)) {
      const step = await deriveKnowledgeRuleScope({
        rule,
        repository,
        ask: (options.ask ?? ((each, head) => governedAsk(context, each, head)))(
          rule,
          repository.head,
        ),
        ...(why === "held" ? { heldProposal: state.held[rule.ruleId]!.value } : {}),
      });
      if (step.status === "waiting") break;
      if (step.status === "awaiting_check") {
        // The proposal's call is spent; keep it, so the next call runs only its check.
        state.held[rule.ruleId] = {
          contentHash: rule.contentHash,
          inputsDigest: step.inputsDigest,
          value: step.proposalValue,
          at: now.toISOString(),
        };
        break;
      }
      delete state.held[rule.ruleId];
      writes.set(rule.ruleId, scopeWrite(rule, step.outcome, now));
      state.attempts[rule.ruleId] = {
        contentHash: rule.contentHash,
        inputsDigest: step.outcome.inputsDigest,
        at: now.toISOString(),
      };
    }
    for (const { rule, why } of due)
      if (why === "stale" && !writes.has(rule.ruleId))
        writes.set(rule.ruleId, staleFallback(rule, repository, now));
    const written =
      writes.size === 0 ? null : await recordKnowledgeRuleScopes(store, [...writes.values()], now);
    await writeKnowledgeRuleScopeState(root, state, ruleIds);
    const stored = [...writes.values()].filter((write) => written?.ruleIds.includes(write.ruleId));
    const derivedCount = stored.filter((write) => write.derivation.outcome === "derived").length;
    return {
      status: "completed",
      derived: derivedCount,
      unsure: stored.length - derivedCount,
      unchanged: writes.size - stored.length,
      waiting: due.length - writes.size,
      version: written?.version ?? null,
    };
  } finally {
    await store.close();
  }
}
