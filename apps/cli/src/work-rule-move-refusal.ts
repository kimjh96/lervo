// ADR-0743, the `work_record` point: `lervo work` refuses a move that gives work to an agent when
// an owner rule's profile denies it by its exact check text, names the rule in the refusal, and
// records the refusal as the rule's `work_record` result for the day's report. A move a denial
// checks and lets pass keeps each rule that names it; the caller records that once the move is
// written. A move no denial Lervo implements checks reads no rule; one that some denial would
// refuse is refused when the rules or the receiver cannot be read, never let pass unchecked (owner
// rule `rule_71ba2fb394f82b0827829cd2`).
import { listAgents } from "@lervo/agent-workforce";
import {
  knowledgeRuleMoveCheckable,
  knowledgeRuleMoveDeniable,
  knowledgeRuleMoveKept,
  knowledgeRuleMoveRefusal,
  knowledgeRuleMoveRefusalText,
  sha256,
  type KnowledgeRuleMoveDenialRule,
  type KnowledgeRuleMoveFacts,
} from "@lervo/repository-knowledge";
import {
  readReportedRules,
  recordOwnerRulePointResult,
  reportedRuleInForce,
  type OwnerRulePointResult,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { hostedLaunchRecordsPath, latestHostedLaunch } from "./hosted-launch-records.js";
import { hostKnowledgeAuthority } from "./knowledge-host-authority.js";
import type { WorkCaller } from "./work-caller.js";

/** What a move refusal reads and writes, replaceable in tests. */
export interface WorkMoveRefusalPorts {
  /** The agent's provider in the registry, or null when it has no record there. */
  provider(root: string, agentId: string): Promise<KnowledgeRuleMoveFacts["receiverProvider"]>;
  /** The rules in force, and the IDs of those that could not be read; throws when none can be. */
  rules(
    root: string,
  ): Promise<{ rules: readonly KnowledgeRuleMoveDenialRule[]; unreadable: readonly string[] }>;
  record(root: string, entry: OwnerRulePointResult): Promise<void>;
  /**
   * The provider the conversation's lead session was launched on, which an agent that joins it to
   * do the work runs on too, or null when the conversation has no launch on this host.
   */
  conversationProvider(workspaceId: string): Promise<string | null>;
}

/**
 * The rules in force from the store this checkout reads, and the IDs of those that did not read.
 * A profile is written only to the store, so where this host never created one, no rule names a
 * point: the check is finished, not missed. A store it cannot read still throws.
 */
export async function ownerRulesInForce(root: string) {
  if (!(await hostKnowledgeAuthority(root)).storeCreated) return { rules: [], unreadable: [] };
  const reported = await readReportedRules(root);
  return { rules: reported.rules.filter(reportedRuleInForce), unreadable: reported.unreadable };
}

export const defaultWorkMoveRefusalPorts: WorkMoveRefusalPorts = {
  provider: async (root, agentId) =>
    (await listAgents(root, { readOnly: true })).find((agent) => agent.agentId === agentId)
      ?.provider ?? null,
  rules: ownerRulesInForce,
  record: recordOwnerRulePointResult,
  conversationProvider: async (workspaceId) =>
    (await latestHostedLaunch(hostedLaunchRecordsPath(), workspaceId))?.provider ?? null,
};

/** Where and by whom the command moves work, as its context says. */
export interface WorkMoveAt {
  readonly repositoryRoot: string;
  readonly caller: Pick<WorkCaller, "agent" | "session">;
  readonly now: Date;
}

const failure = (text: string, ruleId: string | null) =>
  new CommandFailure("work_rule_refused", text, ruleId === null ? {} : { ruleId });

const unreadText = (unreadable: readonly string[] | null) =>
  `Lervo could not read ${unreadable === null ? "the owner rules" : `owner ${unreadable.length === 1 ? "rule" : "rules"} ${unreadable.join(", ")}`}, so it cannot tell that no rule refuses giving this work; no work was given.`;

/**
 * Where the work goes: a conversation the move opens on the provider it names, or an existing
 * conversation the receiver joins or continues in, on the provider its lead session runs on.
 */
export type WorkMoveConversation = { provider: string } | { workspaceId: string };

/**
 * What a move the denials let pass leaves to record once it is written: the `kept` result of each
 * rule whose denial checked it, and a note when the rules could not be read to count it.
 */
export interface RuleCheckedMove {
  readonly results: readonly OwnerRulePointResult[];
  readonly note: string | null;
}

const UNCOUNTED: RuleCheckedMove = {
  results: [],
  note: "Lervo could not read the owner rules, so no rule's work_record point counts this move as kept.",
};

/**
 * Throws the refusal when an owner rule's `work_record` denial refuses giving `receiver` the work:
 * `move` says whether it is new or handed over, `review` whether it reviews other work, and
 * `conversation` where the receiver runs it. A conversation whose provider cannot be read is
 * refused by a denial that depends on it, never let pass unchecked. Otherwise returns what the
 * caller records when the move is written.
 */
export async function refuseRuleDeniedMove(
  at: WorkMoveAt,
  receiver: string,
  move: KnowledgeRuleMoveFacts["move"],
  review: boolean,
  conversation: WorkMoveConversation,
  ports: WorkMoveRefusalPorts = defaultWorkMoveRefusalPorts,
): Promise<RuleCheckedMove> {
  const root = at.repositoryRoot;
  const receiverProvider = await ports.provider(root, receiver).catch(() => null);
  const sessionProvider =
    "provider" in conversation
      ? conversation.provider
      : await ports.conversationProvider(conversation.workspaceId).catch(() => null);
  const facts: KnowledgeRuleMoveFacts = { move, receiverProvider, review, sessionProvider };
  if (!knowledgeRuleMoveCheckable(facts)) return { results: [], note: null };
  // A move no denial would refuse passes even when the rules do not read; only its count is lost.
  const deniable = knowledgeRuleMoveDeniable(facts);
  const read = await ports.rules(root).catch(() => null);
  if (read === null) {
    if (deniable) throw failure(unreadText(null), null);
    return UNCOUNTED;
  }
  if (read.unreadable.length > 0) {
    if (deniable) throw failure(unreadText(read.unreadable), null);
    return UNCOUNTED;
  }
  const result = (ruleId: string, check: string, outcome: OwnerRulePointResult["outcome"]) => ({
    at: at.now.toISOString(),
    ruleId,
    point: "work_record" as const,
    outcome,
    check,
    provider: at.caller.session.provider,
    sessionDigest: sha256(at.caller.session.providerSessionId),
    agentId: at.caller.agent.agentId,
  });
  const refusal = knowledgeRuleMoveRefusal(read.rules, facts);
  if (refusal === null) {
    const kept = knowledgeRuleMoveKept(read.rules, facts);
    return { results: kept.map(({ ruleId, check }) => result(ruleId, check, "kept")), note: null };
  }
  const recorded = await ports.record(root, result(refusal.ruleId, refusal.check, "refused")).then(
    () => true,
    () => false,
  );
  throw failure(knowledgeRuleMoveRefusalText(refusal, recorded), refusal.ruleId);
}
