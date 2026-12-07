import type { ProjectStorage } from "@lervo/project-storage";

import {
  runInstructionCaptureCycle,
  type InstructionCaptureCycleResult,
} from "./instruction-capture-stage.js";
import type { AgentMemoryCycleResult } from "./agent-memory-cycle.js";
import {
  runKnowledgeRuleEnforcementCycle,
  type KnowledgeRuleEnforcementCycleResult,
} from "./knowledge-rule-enforcement-cycle.js";
import {
  runKnowledgeRuleScopeCycle,
  type KnowledgeRuleScopeCycleResult,
} from "./knowledge-rule-scope-cycle.js";
import {
  readReportedRules,
  runOwnerRuleDayReportCycle,
  type OwnerRuleDayReportCycleResult,
} from "./owner-rule-day-report.js";
import {
  runOwnerRuleRepeatCycle,
  type OwnerRuleRepeatCycleResult,
} from "./owner-rule-repeat-cycle.js";
import {
  runOwnerRuleTurnRejudgeCycle,
  type OwnerRuleTurnRejudgeResult,
} from "./owner-rule-turn-rejudge-cycle.js";

export interface OwnerTurnCaptureWorkResult {
  instructionCapture: InstructionCaptureCycleResult;
  agentMemory: AgentMemoryCycleResult;
  ruleScope: KnowledgeRuleScopeCycleResult;
  /**
   * ADR-0743: the profile of a rule in force with none for its text. Only the host that applies
   * owner rules writes it; another host's cycle says so.
   */
  ruleEnforcement: KnowledgeRuleEnforcementCycleResult | { status: "not_rule_writer" };
  /** ADR-0738, ADR-0745: a turn its `Stop` left unchecked, judged while turns run too. */
  turnJudgment: OwnerRuleTurnRejudgeResult;
  /** ADR-0743: the previous UTC day's rule report, written once. */
  ruleReport: OwnerRuleDayReportCycleResult | { status: "unavailable" };
  /**
   * ADR-0744: a third repeat's violation events, and the `required` raise and return they decide.
   * Only the host that applies owner rules writes them; another host's cycle says so.
   */
  ruleRepeats: OwnerRuleRepeatCycleResult | { status: "unavailable" | "not_rule_writer" };
}

/**
 * ADR-0467 owner-turn work of one resident cycle on any host, owner or not: assess this host's
 * own queued turns under this host's delegation and budget, apply the owner rules stored, derive
 * the scope of owner rules that have none yet, and keep agents' memory current (ADR-0693, ADR-0701). It writes no repository
 * bytes, so it is not gated on the ADR-0466 convergence owner lease.
 * Each part fails closed on its own and never blocks convergence.
 */
export async function runOwnerTurnCaptureWork(input: {
  storage: ProjectStorage;
  provider: "codex" | "claude";
  executable?: string;
  admissionDirectory?: string;
  signal: AbortSignal;
  liveWorkPending(): Promise<boolean>;
  providerQuantum?: { remaining: number };
  /**
   * Applies the owner rules capture and intake stored (ADR-0545), between capture and scope
   * derivation, so a rule this cycle captured is due for derivation in the same cycle, placed
   * when the cycle is admitted both its calls (ADR-0732). Only the convergence owner or a single
   * host passes it; a failure leaves every candidate stored.
   */
  applyOwnerStatedInstructions?: (() => Promise<unknown>) | undefined;
}): Promise<OwnerTurnCaptureWorkResult> {
  const context = {
    storage: input.storage,
    provider: input.provider,
    ...(input.executable === undefined ? {} : { executable: input.executable }),
    ...(input.admissionDirectory === undefined
      ? {}
      : { admissionDirectory: input.admissionDirectory }),
    signal: input.signal,
    liveWorkPending: input.liveWorkPending,
    ...(input.providerQuantum === undefined ? {} : { providerQuantum: input.providerQuantum }),
    now: () => new Date(),
  };
  const instructionCapture = await runInstructionCaptureCycle(context).catch(
    (): InstructionCaptureCycleResult => ({ status: "unavailable" }),
  );
  await input.applyOwnerStatedInstructions?.().catch(() => undefined);
  // Rule lifecycle, "Deriving scope": a rule this cycle captured and applied is due in the same
  // cycle, through the path every earlier rule takes.
  const ruleScope = await runKnowledgeRuleScopeCycle(context).catch(
    (): KnowledgeRuleScopeCycleResult => ({ status: "unavailable" }),
  );
  // ADR-0743: after scope, so a rule this cycle applied is placed through the same path as every
  // rule intake could not place. It writes rule profiles, so only the host that applies the rules.
  const ruleEnforcement: OwnerTurnCaptureWorkResult["ruleEnforcement"] =
    input.applyOwnerStatedInstructions === undefined
      ? { status: "not_rule_writer" }
      : await runKnowledgeRuleEnforcementCycle(context).catch(
          (): KnowledgeRuleEnforcementCycleResult => ({ status: "unavailable" }),
        );
  // ADR-0745: admitted while a turn runs, one call at a time, never spending the share.
  const turnJudgment = await runOwnerRuleTurnRejudgeCycle(context).catch(
    (): OwnerRuleTurnRejudgeResult => ({ status: "unavailable" }),
  );
  // ADR-0743: no provider call, so it runs whether or not a turn runs.
  const ruleReport = await (async () => {
    const root = input.storage.paths.repositoryRoot;
    return runOwnerRuleDayReportCycle({
      root,
      now: context.now(),
      rules: () => readReportedRules(root),
    });
  })().catch((): OwnerTurnCaptureWorkResult["ruleReport"] => ({ status: "unavailable" }));
  // ADR-0744: no provider call; it writes rule profiles, so only the host that applies the rules.
  const ruleRepeats: OwnerTurnCaptureWorkResult["ruleRepeats"] =
    input.applyOwnerStatedInstructions === undefined
      ? { status: "not_rule_writer" }
      : await (async () =>
          runOwnerRuleRepeatCycle({
            root: input.storage.paths.repositoryRoot,
            now: context.now(),
          }))().catch((): OwnerTurnCaptureWorkResult["ruleRepeats"] => ({ status: "unavailable" }));
  // ADR-0693 upkeep: no AI reads an agent's turn (ADR-0701). ADR-0542: transcript reading is the
  // resident's, so the hook bundle never loads this module.
  const agentMemory = await import("./agent-memory-cycle.js")
    .then(({ runAgentMemoryCycle }) => runAgentMemoryCycle(context))
    .catch((): AgentMemoryCycleResult => ({ status: "unavailable" }));
  return {
    instructionCapture,
    agentMemory,
    ruleScope,
    ruleEnforcement,
    turnJudgment,
    ruleReport,
    ruleRepeats,
  };
}
