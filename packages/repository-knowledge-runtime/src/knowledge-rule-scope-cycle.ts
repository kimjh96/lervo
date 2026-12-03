// Rule lifecycle, "Deriving scope", in the knowledge resident. Every owner rule whose text names no
// scope and has no derivation for its current text is derived here: a rule capture just stored,
// one intake stored, and each rule stored before derivation existed. One path decides all of
// them, so a rule's scope never depends on how it entered.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleScopeDue,
  sha256,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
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
      derived: number;
      unsure: number;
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

/** The rules a derivation is due for, oldest-known first by rule ID so retries are stable. */
async function dueRules(store: KnowledgeStoreStorage, now: Date): Promise<KnowledgeRuleProfile[]> {
  const ledger = readKnowledgeStore(store);
  if (knowledgeAuthority(ledger, store.manifest.projectId) !== "store") return [];
  const due: KnowledgeRuleProfile[] = [];
  const items = [...ledger.items.values()]
    .filter((item) => item.kind === "owner_rule")
    .sort((left, right) => (left.itemId < right.itemId ? -1 : 1));
  for (const item of items) {
    const text = new TextDecoder().decode(await readKnowledgeContent(store, item.contentHash));
    const rule = knowledgeRuleProfile(item.itemId, text, item.contentHash);
    if (rule === null) continue;
    const profile = await readKnowledgeRuleProfile(store, ledger, item.itemId);
    if (knowledgeRuleScopeDue(rule, profile, now)) due.push(rule);
  }
  return due;
}

function scopeWrite(
  rule: KnowledgeRuleProfile,
  derived: KnowledgeRuleScopeOutcome,
  now: Date,
): KnowledgeRuleScopeWrite {
  const { decision } = derived;
  const record = {
    basedOn: rule.contentHash,
    evidenceRefs: derived.evidenceRefs,
    by: "lervo" as const,
    decidedAt: now.toISOString(),
  };
  return decision.outcome === "derived"
    ? {
        ruleId: rule.ruleId,
        scope: decision.scope,
        documents: decision.documents,
        derivation: { ...record, outcome: "derived", reasonIds: [], grounds: decision.grounds },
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
 * One resident cycle of scope derivation. Its decisions are published in one store version. A
 * deferred call stops the cycle, and a failed one leaves its rule for the next, so a rule is never
 * stored as derived without its check.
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
    const due = await dueRules(store, now);
    if (due.length === 0) return { status: "idle" };
    const repository = await (options.readRepository ?? readKnowledgeRuleScopeRepository)(root);
    const writes: KnowledgeRuleScopeWrite[] = [];
    for (const rule of due.slice(0, RULES_PER_CYCLE)) {
      const derived = await deriveKnowledgeRuleScope({
        rule,
        repository,
        ask: (options.ask ?? ((each, head) => governedAsk(context, each, head)))(
          rule,
          repository.head,
        ),
      });
      if (derived === null) break;
      writes.push(scopeWrite(rule, derived, now));
    }
    const written =
      writes.length === 0 ? null : await recordKnowledgeRuleScopes(store, writes, now);
    const stored = new Set(written?.ruleIds ?? []);
    const kept = writes.filter((write) => stored.has(write.ruleId));
    const derived = kept.filter((write) => write.derivation.outcome === "derived").length;
    return {
      status: "completed",
      derived,
      unsure: kept.length - derived,
      waiting: due.length - kept.length,
      version: written?.version ?? null,
    };
  } finally {
    await store.close();
  }
}
