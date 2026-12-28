// The pre-tool hook's enforcement within a knowledge delivery (ADR-0687, ADR-0743): holds an action
// the session may not take yet, tells a change it has not acknowledged, and refuses a call an owner
// rule's profile denies.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type {
  KnowledgeDeliveryTrigger,
  TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import type { KnowledgeGateAction, KnowledgeVersionVerification } from "./knowledge-action-gate.js";
import type { GateMarkerReplayFailure } from "./knowledge-gate-marker-replay.js";
import type { SessionAgentLookup } from "./session-agent.js";
import { enforceBeforeToolCall } from "./terminal-knowledge-enforcement.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { refuseRuleDeniedCall, type TerminalRuleCallInput } from "./terminal-rule-call-refusal.js";

/** What the hook knows about the session's enforcement; only the pre-tool hook passes it. */
export interface TerminalKnowledgeEnforcementInput {
  /**
   * What the session's launch records say of its agent: an agent's actions are checked, a session
   * no record names is never held, and an `unreadable` one's actions are refused, since nobody
   * knows which acknowledgement to compare.
   */
  agent: SessionAgentLookup;
  versionVerification: KnowledgeVersionVerification;
  /**
   * Whether the hook still answers with this delivery. Once its deadline passed, the action ran
   * unchecked and the hook records it as `failed_open`; a check that finishes after that is
   * recorded as its late outcome under the same check ID (ADR-0855).
   */
  answering: () => boolean;
  /** The check ID that ties a late check to the hook's record of the action it let run. */
  checkId: (action: KnowledgeGateAction) => string;
  /** What the hook read of the call for an owner rule's `tool_call` denial (ADR-0743). */
  call?: TerminalRuleCallInput;
}

/**
 * The pre-tool hook's enforcement for a delivery: holds the call's first action the session may not
 * take yet, or tells the change it has not acknowledged, and records what it told. A call the gate
 * lets through is then refused when an owner rule's profile denies it (ADR-0743).
 */
export async function enforceAndTell(
  enforcement: TerminalKnowledgeEnforcementInput,
  context: {
    storage: KnowledgeStoreStorage;
    rules: DeliverableKnowledgeRules;
    session: TerminalKnowledgeSession;
    triggers: readonly KnowledgeDeliveryTrigger[];
    input: {
      evidenceRoot: string;
      provider: TerminalIntegrationProvider;
      providerSessionId: string;
      executionRoot: string;
      calls: readonly TerminalKnowledgeCall[];
      characterLimit: number;
      now: Date;
    };
    record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;
  },
): Promise<{
  session: TerminalKnowledgeSession;
  texts: string[];
  denied: boolean;
  replayFailure: GateMarkerReplayFailure | null;
  recordNotices: string[];
}> {
  const { input } = context;
  const enforced = await enforceBeforeToolCall({
    storage: context.storage,
    rules: context.rules,
    session: context.session,
    triggers: context.triggers,
    agent: enforcement.agent,
    providerSessionId: input.providerSessionId,
    executionRoot: input.executionRoot,
    characterLimit: input.characterLimit,
    versionVerification: enforcement.versionVerification,
    answering: enforcement.answering,
    checkId: enforcement.checkId,
    now: input.now,
  });
  const told = enforced.held ?? enforced.change;
  const session =
    told === null
      ? enforced.session
      : await context.record({
          session: enforced.session,
          trigger: enforced.held === null ? "tool_call" : "gate",
          decision: enforced.held === null ? "context" : "deny",
          loadedRuleIds: told.shownRuleIds,
          selectedRuleIds: told.shownRuleIds,
          omittedRules: [],
          ruleForms: told.shownRuleIds.map((ruleId) => ({ ruleId, form: "full" as const })),
          outputCharacters: told.text.length,
        });
  const texts = told === null ? [] : [told.text];
  const { replayFailure, recordNotices } = enforced;
  if (enforced.held !== null || enforcement.call === undefined)
    return {
      session,
      texts,
      denied: enforced.held !== null,
      replayFailure,
      recordNotices,
    };
  const refused = await refuseRuleDeniedCall({
    evidenceRoot: input.evidenceRoot,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    agent: enforcement.agent,
    rules: context.rules.rules,
    call: enforcement.call,
    now: input.now,
  });
  if (refused !== null) texts.push(refused);
  return { session, texts, denied: refused !== null, replayFailure, recordNotices };
}
