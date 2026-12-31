// ADR-0743, "Rules with no profile are placed by the resident": the knowledge resident derives the
// enforcement profile of an owner rule in force that has none for its current text, whether intake
// could not derive one, the rule came from capture, or it was stored before profiles existed. One
// rule per cycle, through the same proposal and independent check as intake, stored in one version
// with the evidence of its own two answers.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  decidedOnOtherSentences,
  knowledgeAuthority,
  knowledgeRuleDeliveredToken,
  knowledgeRuleProfile,
  knowledgeRuleUncoveredActions,
  sha256,
  withStoredKnowledgeRuleProfile,
  type KnowledgeRuleAction,
  type KnowledgeRuleCiCheck,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import {
  readKnowledgeRuleEnforcementState,
  writeKnowledgeRuleEnforcementEntry,
  type KnowledgeRuleEnforcementState,
} from "./knowledge-rule-enforcement-attempts.js";
import {
  deriveKnowledgeRuleEnforcementStep,
  readKnowledgeRuleCiChecks,
  type KnowledgeRuleEnforcementPlacement,
} from "./knowledge-rule-enforcement-place.js";
import { recordKnowledgeRuleEnforcements } from "./knowledge-rule-enforcement-write.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { knowledgeRulePartsNow } from "./knowledge-rule-holds-now.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";
import { currentOwnerRuleIds } from "./knowledge-rule-scope-place.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { knowledgeStoreWritable } from "./knowledge-store-writability.js";

export const KNOWLEDGE_RULE_ENFORCEMENT_STAGE = "owner_rule_enforcement";
/**
 * How long a text whose derivation ran and placed no profile waits before it is derived again.
 * The rule stays `no_profile` in `owner_rule_unenforced` meanwhile, so the owner sees it.
 */
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * `placed`: the profile is stored in `version`. `waiting`: a call was held back before it ran or
 * cut by the resident's stop, or the proposal is kept for its check; no attempt is spent. `not_placed`: the derivation ran and
 * placed nothing, and the text waits a day; `checks_unreadable` spends no call and no attempt, and
 * `attempt_unrecorded` makes no call, since the attempt it would spend could not be recorded first.
 * `dropped`: the rule's text or profile changed while it was derived.
 */
export type KnowledgeRuleEnforcementCycleResult =
  | { status: "unavailable" | "idle" }
  | { status: "placed"; ruleId: string; version: number }
  | { status: "waiting" | "dropped"; ruleId: string }
  | {
      status: "not_placed";
      ruleId: string;
      reason:
        | Extract<KnowledgeRuleEnforcementPlacement, { status: "not_placed" }>["reason"]
        | "attempt_unrecorded";
    };

/**
 * The resident's call: governed by the delegation, the host admission, and the budget. A call
 * marked `placement` is admitted on intake's terms (ADR-0733, ADR-0769): outside the foreground share's
 * class order, one call at a time.
 */
function governedAsk(
  context: InstructionCaptureContext,
  rule: KnowledgeRuleProfile,
): KnowledgeRuleScopeAsk {
  return async ({ stage, systemPrompt, request, placement }) => {
    const key = sha256(
      canonicalJson([rule.ruleId, knowledgeRuleDeliveredToken(rule), "enforcement", stage]),
    );
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: stage === "derive" ? "ruleenforce" : "ruleenforcecheck",
        turnEventPrefix: "kren",
        stage: KNOWLEDGE_RULE_ENFORCEMENT_STAGE,
        ...(placement === true ? { purpose: "owner_rule_placement" } : {}),
      },
      systemPrompt,
      catalogEntries: [],
      sourceRevision: rule.contentHash,
      request: async () => request,
    });
    if (call.status === "assessed") return { status: "answered", value: call.value };
    if (call.status === "deferred")
      return {
        status: "deferred",
        ...(call.attempted === true ? { attempted: true } : {}),
        ...(call.reason === "knowledge_cancelled" ? { cut: true } : {}),
      };
    return { status: "failed" };
  };
}

/**
 * What a derivation of `rule` rests on, as the hash its attempts are kept by: its text, and the
 * sentences told as no longer holding, so a changed part starts afresh as a changed text does.
 */
function derivedOn(rule: KnowledgeRuleProfile): string {
  const told = knowledgeRuleDeliveredToken(rule);
  return told === rule.contentHash ? told : sha256(told);
}

interface DueRule {
  /** The rule with the sentences of it that no longer hold. */
  rule: KnowledgeRuleProfile;
  /** The actions of the scope the rule is stored with, which its profile must cover. */
  actions: readonly KnowledgeRuleAction[];
  /** A proposal kept for this text, whose check runs without proposing again. */
  held: unknown;
  /** When this text's last derivation spent its attempt; null when none did. */
  attemptedAt: number | null;
  /** When a call of this text was last held back before it ran; null when none was. */
  waitedAt: number | null;
}

/**
 * The next rule due: in force or dormant, with no profile for its current text or one Lervo
 * decided that leaves an action of its stored scope with no point (ADR-0852) or that rests on
 * other sentences than hold now, and no attempt
 * spent on that text in the last day, a kept proposal's check included. A rule whose call was held back goes behind
 * every rule that was not, the one held back longest ago first, so a rule whose calls keep waiting
 * never holds back the others. Among the rest, a kept proposal goes first, then texts never
 * derived, then the oldest retry, so one rule that keeps failing never starves the others.
 */
async function nextDueRule(
  store: KnowledgeStoreStorage,
  state: KnowledgeRuleEnforcementState,
  now: Date,
): Promise<DueRule | null> {
  const ledger = readKnowledgeStore(store);
  if (knowledgeAuthority(ledger, store.manifest.projectId) !== "store") return null;
  const due: DueRule[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "owner_rule") continue;
    const text = new TextDecoder().decode(await readKnowledgeContent(store, item.contentHash));
    const stated = knowledgeRuleProfile(item.itemId, text, item.contentHash);
    if (stated === null) continue;
    const profile = await readKnowledgeRuleProfile(store, ledger, item.itemId);
    if (profile.state === "superseded" || profile.state === "retired") continue;
    const { replacedParts, endedParts } = await knowledgeRulePartsNow(store, ledger, profile, text);
    const rule = {
      ...withStoredKnowledgeRuleProfile(stated, profile),
      replacedParts,
      endedParts,
    };
    const basis = derivedOn(rule);
    if (
      profile.enforcement !== undefined &&
      !decidedOnOtherSentences(profile.enforcement, knowledgeRuleDeliveredToken(rule)) &&
      (profile.enforcement.by !== "lervo" ||
        knowledgeRuleUncoveredActions(profile.scope.actions, profile.enforcement).length === 0)
    )
      continue;
    const held = state.held[rule.ruleId];
    const attempt = state.attempts[rule.ruleId];
    const attemptedAt = attempt?.contentHash === basis ? Date.parse(attempt.at) : null;
    const waited = state.waited[rule.ruleId];
    const waitedAt = waited?.contentHash === basis ? Date.parse(waited.at) : null;
    // A kept proposal gives its attempt back, so a recent attempt means a call that may have run.
    if (attemptedAt !== null && now.getTime() - attemptedAt < RETRY_AFTER_MS) continue;
    const kept = held?.contentHash === basis ? held.value : undefined;
    due.push({ rule, actions: profile.scope.actions, held: kept, attemptedAt, waitedAt });
  }
  const tier = (each: DueRule) => (each.held !== undefined ? 0 : each.attemptedAt === null ? 1 : 2);
  const waitedOrder = (each: DueRule) => each.waitedAt ?? -1;
  due.sort(
    (left, right) =>
      waitedOrder(left) - waitedOrder(right) ||
      tier(left) - tier(right) ||
      (left.attemptedAt ?? 0) - (right.attemptedAt ?? 0) ||
      (left.rule.ruleId < right.rule.ruleId ? -1 : 1),
  );
  return due[0] ?? null;
}

/**
 * One resident cycle of enforcement placement: at most one rule and its two calls. A profile is
 * stored only on the text it was derived on and only while that text still has none, so an owner
 * who set one meanwhile keeps theirs.
 */
export async function runKnowledgeRuleEnforcementCycle(
  context: InstructionCaptureContext,
  options: {
    openStore?: (root: string) => Promise<KnowledgeStoreStorage>;
    readCiChecks?: (root: string) => Promise<KnowledgeRuleCiCheck[]>;
    /** The provider call; the resident's governed one unless a test supplies another. */
    ask?: (rule: KnowledgeRuleProfile) => KnowledgeRuleScopeAsk;
  } = {},
): Promise<KnowledgeRuleEnforcementCycleResult> {
  const root = context.storage.paths.repositoryRoot;
  const store = await (options.openStore ?? openKnowledgeStoreStorage)(root);
  try {
    if (!knowledgeStoreWritable(store)) return { status: "unavailable" };
    const now = context.now();
    const state = await readKnowledgeRuleEnforcementState(root);
    const due = await nextDueRule(store, state, now);
    if (due === null) return { status: "idle" };
    const { rule } = due;
    const basis = derivedOn(rule);
    // Proposing without the jobs would drop every `ci` point as one the repository does not run.
    const ciChecks = await (options.readCiChecks ?? readKnowledgeRuleCiChecks)(root).catch(
      () => null,
    );
    if (ciChecks === null)
      return { status: "not_placed", ruleId: rule.ruleId, reason: "checks_unreadable" };
    const ask = (options.ask ?? ((each) => governedAsk(context, each)))(rule);
    // ADR-0769: ADR-0733 terms for a text's first derivation, as intake would have run it. Its two
    // calls are bounded by the text, since a derivation that runs either places a profile or spends
    // the attempt. A retry after a derivation that placed nothing takes the foreground share.
    const placement = due.attemptedAt === null;
    const record = (entry: Parameters<typeof writeKnowledgeRuleEnforcementEntry>[2]) =>
      writeKnowledgeRuleEnforcementEntry(root, rule.ruleId, entry, currentOwnerRuleIds(store));
    const attempt = state.attempts[rule.ruleId];
    const waited = { contentHash: basis, at: now.toISOString() };
    // The attempt is spent before any call, so a derivation that runs and then fails to store what
    // it placed, or to record what it spent, still waits a day instead of running every cycle. A
    // call held back before it ran or cut by the resident's stop, or a proposal kept for its check,
    // gives the attempt back.
    const spent = await record({
      attempt: { contentHash: basis, at: now.toISOString() },
      held: state.held[rule.ruleId],
      waited: state.waited[rule.ruleId],
    }).then(
      () => true,
      () => false,
    );
    if (!spent) return { status: "not_placed", ruleId: rule.ruleId, reason: "attempt_unrecorded" };
    const step = await deriveKnowledgeRuleEnforcementStep({
      rule,
      ciChecks,
      actions: due.actions,
      ask: placement ? (call) => ask({ ...call, placement: true }) : ask,
      now,
      ...(due.held === undefined ? {} : { heldProposal: due.held }),
    });
    switch (step.status) {
      case "waiting":
        await record({ attempt, held: state.held[rule.ruleId], waited });
        return { status: "waiting", ruleId: rule.ruleId };
      case "held":
        await record({
          attempt,
          held: { contentHash: basis, value: step.proposalValue, at: now.toISOString() },
          waited,
        });
        return { status: "waiting", ruleId: rule.ruleId };
      case "not_placed":
        // The attempt is already spent; a proposal kept for this text is not checked again.
        await record({
          attempt: { contentHash: basis, at: now.toISOString() },
          held: undefined,
          waited: undefined,
        });
        return { status: "not_placed", ruleId: rule.ruleId, reason: step.reason };
      case "kept":
        return { status: "dropped", ruleId: rule.ruleId };
      case "placed": {
        const { enforcement } = step;
        const written = await recordKnowledgeRuleEnforcements(store, {
          profiles: [
            {
              ruleId: rule.ruleId,
              points: enforcement.points,
              none: enforcement.none,
              noMechanism: enforcement.noMechanism,
              placeOn: knowledgeRuleDeliveredToken(rule),
            },
          ],
          decider: { by: "lervo", evidenceRefs: enforcement.evidenceRefs },
          now,
        });
        await record({ attempt: undefined, held: undefined, waited: undefined });
        return written.version === null
          ? { status: "dropped", ruleId: rule.ruleId }
          : { status: "placed", ruleId: rule.ruleId, version: written.version };
      }
      default:
        return step satisfies never;
    }
  } finally {
    await store.close();
  }
}
