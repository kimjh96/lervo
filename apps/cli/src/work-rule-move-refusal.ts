// ADR-0743, the `work_record` point: `lervo work` refuses a move that gives work to an agent when
// an owner rule's profile denies it by its exact check text, names the rule in the refusal, and
// records the refusal as the rule's `work_record` result for the day's report. A move no denial
// Lervo implements could refuse reads no rule; one that some could is refused when the rules or
// the receiver cannot be read, never let pass unchecked (owner rule `rule_71ba2fb394f82b0827829cd2`).
import { listAgents } from "@lervo/agent-workforce";
import {
  knowledgeRuleMoveDeniable,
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
}

export const defaultWorkMoveRefusalPorts: WorkMoveRefusalPorts = {
  provider: async (root, agentId) =>
    (await listAgents(root, { readOnly: true })).find((agent) => agent.agentId === agentId)
      ?.provider ?? null,
  rules: async (root) => {
    // A profile is written only to the store, so where this host never created one, no rule names
    // a move denial: the check is finished, not missed. A store it cannot read still throws.
    if (!(await hostKnowledgeAuthority(root)).storeCreated) return { rules: [], unreadable: [] };
    const reported = await readReportedRules(root);
    return { rules: reported.rules.filter(reportedRuleInForce), unreadable: reported.unreadable };
  },
  record: recordOwnerRulePointResult,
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
 * Throws the refusal when an owner rule's `work_record` denial refuses giving `receiver` the work:
 * `move` says whether it is new or handed over, `review` whether it reviews other work, and
 * `sessionProvider` the provider of the conversation the move opens, or null when it opens none.
 */
export async function refuseRuleDeniedMove(
  at: WorkMoveAt,
  receiver: string,
  move: KnowledgeRuleMoveFacts["move"],
  review: boolean,
  sessionProvider: string | null,
  ports: WorkMoveRefusalPorts = defaultWorkMoveRefusalPorts,
): Promise<void> {
  const root = at.repositoryRoot;
  const receiverProvider = await ports.provider(root, receiver).catch(() => null);
  const facts: KnowledgeRuleMoveFacts = { move, receiverProvider, review, sessionProvider };
  if (!knowledgeRuleMoveDeniable(facts)) return;
  const read = await ports.rules(root).catch(() => null);
  if (read === null) throw failure(unreadText(null), null);
  if (read.unreadable.length > 0) throw failure(unreadText(read.unreadable), null);
  const refusal = knowledgeRuleMoveRefusal(read.rules, facts);
  if (refusal === null) return;
  const recorded = await ports
    .record(root, {
      at: at.now.toISOString(),
      ruleId: refusal.ruleId,
      point: "work_record",
      outcome: "refused",
      check: refusal.check,
      provider: at.caller.session.provider,
      sessionDigest: sha256(at.caller.session.providerSessionId),
      agentId: at.caller.agent.agentId,
    })
    .then(
      () => true,
      () => false,
    );
  throw failure(knowledgeRuleMoveRefusalText(refusal, recorded), refusal.ruleId);
}
