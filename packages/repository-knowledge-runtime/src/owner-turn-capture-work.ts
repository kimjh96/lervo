import type { ProjectStorage } from "@lervo/project-storage";
import { withProcessCostScope } from "@lervo/repository-knowledge";

import {
  runInstructionCaptureCycle,
  type InstructionCaptureCycleResult,
} from "./instruction-capture-stage.js";
import type { GovernedCallDeferral } from "./instruction-capture-assessment.js";
import { pruneExpiredAgentTurns } from "./instruction-capture-agent-turn.js";
import type { AgentMemoryCycleResult, runAgentMemoryCycle } from "./agent-memory-cycle.js";
import {
  runAgentMemoryStep,
  type AgentMemoryStep,
  type AgentMemoryStepUnkept,
} from "./agent-memory-step-failures.js";
import {
  runOwnerTurnStep,
  type OwnerRuleApply,
  type OwnerTurnStep,
} from "./owner-turn-step-failures.js";
import {
  runKnowledgeRuleEnforcementCycle,
  type KnowledgeRuleEnforcementCycleResult,
} from "./knowledge-rule-enforcement-cycle.js";
import { readKnowledgeRuleCiChecks } from "./knowledge-rule-enforcement-place.js";
import {
  runKnowledgeRuleScopeCycle,
  type KnowledgeRuleScopeCycleResult,
} from "./knowledge-rule-scope-cycle.js";
import { judgmentCostSection } from "./judgment-cost-section.js";
import { readRuleDeliveries } from "./rule-delivery-reads.js";
import { ruleDeliverySection } from "./rule-delivery-section.js";
import { readActionCheckRecords } from "./owner-rule-action-check-reads.js";
import { recordOwnerRuleCiResults } from "./owner-rule-ci-results.js";
import { readOwnerRuleDayReport, readReportedRules } from "./owner-rule-day-report.js";
import {
  runOwnerRuleDayReportCycle,
  type OwnerRuleDayReportCycleResult,
} from "./owner-rule-day-report-cycle.js";
import {
  runOwnerRuleDenialEffectCycle,
  type OwnerRuleDenialEffectCycleResult,
} from "./owner-rule-denial-effects.js";
import {
  runOwnerRuleRepeatCycle,
  type OwnerRuleRepeatCycleResult,
} from "./owner-rule-repeat-cycle.js";
import { ruleSendBackSection } from "./owner-rule-send-back-section.js";
import { readSendBackRecords } from "./owner-rule-send-back-store.js";
import {
  drainOwnerRuleTurnRejudges,
  type OwnerRuleTurnRejudgeDrainResult,
} from "./owner-rule-turn-rejudge-drain.js";
import { pruneLeftPrivateWrites } from "./private-file-replace.js";
import { scanSessionUsage } from "./session-usage-reads.js";
import { upgradePreemptionError } from "./upgrade-preemption.js";

export interface OwnerTurnCaptureWorkResult {
  instructionCapture: InstructionCaptureCycleResult;
  agentMemory: AgentMemoryCycleResult;
  ruleScope: KnowledgeRuleScopeCycleResult;
  /**
   * ADR-0743: the profile of a rule in force with none for its text. Only the host that applies
   * owner rules writes it; another host's cycle says so.
   */
  ruleEnforcement: KnowledgeRuleEnforcementCycleResult | { status: "not_rule_writer" };
  /**
   * ADR-0738, ADR-0745, ADR-0773: the turns `Stop` left unchecked, judged while turns run too,
   * until none is due or the cycle's time is spent.
   */
  turnJudgment: OwnerRuleTurnRejudgeDrainResult | { status: "unavailable" };
  /** ADR-0743: the previous UTC day's rule report, written once. */
  ruleReport: OwnerRuleDayReportCycleResult | { status: "unavailable" };
  /**
   * ADR-0744: a third repeat's violation events, and the `required` raise and return they decide.
   * Only the host that applies owner rules writes them; another host's cycle says so.
   */
  ruleRepeats: OwnerRuleRepeatCycleResult | { status: "unavailable" | "not_rule_writer" };
  /** ADR-0761: what settled agent turns did that a denial in force should have refused. */
  denialEffects: OwnerRuleDenialEffectCycleResult | { status: "unavailable" };
  /**
   * The provider calls this cycle's steps asked for and had put off, counted by stage and reason;
   * empty when none was. A stage that made no call and is absent here asked for none.
   */
  deferredCalls: DeferredCalls;
  /**
   * The steps whose outcome could not be written to their failure record, each with why and the
   * outcome; empty when every one was kept. Agent memory's steps are told apart by their name, since
   * they have a record of their own. The attention report cannot show such a failure, so the
   * cycle's own line does (owner rule rule_71ba2fb3).
   */
  unkeptOutcomes: Partial<Record<OwnerTurnStep | `agent_memory.${AgentMemoryStep}`, string>>;
}

type DeferredCalls = Record<string, Partial<Record<GovernedCallDeferral, number>>>;

/** What the work reports of a step that failed; why it failed is kept as that step's failure. */
const UNAVAILABLE = { status: "unavailable" } as const;

/** The enforcement endings that say a record or the forge failed, not that a rule got no profile. */
const ENFORCEMENT_FAILURES: ReadonlySet<string> = new Set([
  "attempt_unrecorded",
  "checks_unreadable",
]);

const enforcementFailure = (result: KnowledgeRuleEnforcementCycleResult): string | null =>
  result.status === "not_placed" && ENFORCEMENT_FAILURES.has(result.reason) ? result.reason : null;

/**
 * ADR-0467 owner-turn work of one resident cycle on any host, owner or not: assess this host's
 * own queued turns under this host's delegation and budget, apply the owner rules stored, derive
 * the scope of owner rules that have none yet, and keep agents' memory current (ADR-0693, ADR-0701). It writes no repository
 * bytes, so it is not gated on the ADR-0466 convergence owner lease.
 * Each part fails closed on its own and never blocks convergence; its failure is kept until it next
 * succeeds (`runOwnerTurnStep`).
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
  applyOwnerStatedInstructions?: OwnerRuleApply | undefined;
  /** ADR-0982: asked between the parts; once it answers true, the parts left stay due. */
  mustYield?: () => Promise<boolean>;
  /** Gets `unkeptOutcomes` when the work gives way, since no result carries them then. */
  leftUnkept?: (outcomes: OwnerTurnCaptureWorkResult["unkeptOutcomes"]) => void;
}): Promise<OwnerTurnCaptureWorkResult> {
  const deferredCalls: DeferredCalls = {};
  const unkeptOutcomes: OwnerTurnCaptureWorkResult["unkeptOutcomes"] = {};
  // Each part has settled its own writes before the next, so the cycle can end between any two.
  const beforeNextPart = async () => {
    if ((await input.mustYield?.()) !== true) return;
    if (Object.keys(unkeptOutcomes).length > 0) input.leftUnkept?.(unkeptOutcomes);
    throw upgradePreemptionError();
  };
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
    noteDeferredCall(stage: string, reason: GovernedCallDeferral) {
      const reasons = (deferredCalls[stage] ??= {});
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    },
    now: () => new Date(),
  };
  const kept = <T>(
    name: OwnerTurnStep,
    run: () => Promise<T>,
    failed?: (value: T) => string | null,
  ) =>
    runOwnerTurnStep({
      root: () => input.storage.paths.repositoryRoot,
      step: name,
      now: context.now(),
      signal: input.signal,
      run,
      failed,
      unkept: (why) => {
        unkeptOutcomes[name] = why;
      },
    });
  // Each step runs in its own process cost scope under `owner_turns`, so a host log names the step
  // that spent the cycle's CPU (pli_97862789: 1,199 of 1,857 owner-turn CPU seconds had no step).
  const step: typeof kept = (name, run, failed) =>
    kept(name, () => withProcessCostScope(name, async () => run()), failed);
  const instructionCapture = await step("instruction_capture", () =>
    runInstructionCaptureCycle(context),
  );
  const root = () => input.storage.paths.repositoryRoot;
  await step("agent_turn_cleanup", () => pruneExpiredAgentTurns(root(), context.now()));
  await step("private_write_cleanup", () => pruneLeftPrivateWrites(root(), context.now()));
  await beforeNextPart();
  if (input.applyOwnerStatedInstructions !== undefined) {
    const applied = await kept("apply_rules", input.applyOwnerStatedInstructions);
    if (applied?.placementMarkUnkept !== undefined)
      unkeptOutcomes.placement_mark = applied.placementMarkUnkept;
  }
  await beforeNextPart();
  // Rule lifecycle, "Deriving scope": a rule this cycle captured and applied is due in the same
  // cycle, through the path every earlier rule takes.
  const ruleScope = await step("rule_scope", () => runKnowledgeRuleScopeCycle(context));
  await beforeNextPart();
  // ADR-0743: after scope, so a rule this cycle applied is placed through the same path as every
  // rule intake could not place. It writes rule profiles, so only the host that applies the rules.
  const ruleEnforcement: OwnerTurnCaptureWorkResult["ruleEnforcement"] =
    input.applyOwnerStatedInstructions === undefined
      ? { status: "not_rule_writer" }
      : ((await step(
          "rule_enforcement",
          () => runKnowledgeRuleEnforcementCycle(context),
          enforcementFailure,
        )) ?? UNAVAILABLE);
  await beforeNextPart();
  // ADR-0745: admitted while a turn runs, one call at a time, never spending the share. ADR-0773:
  // every due turn in the cycle, so the judged keep pace with the turns a team ends.
  const turnJudgment = await step("turn_judgment", () => drainOwnerRuleTurnRejudges(context));
  await beforeNextPart();
  // ADR-0743: no provider call, so it runs whether or not a turn runs. The day's CI jobs come from
  // the runs the resident read outside the cycle (ADR-0962); until then the report waits.
  const ruleReport = await step("rule_report", () => {
    const root = input.storage.paths.repositoryRoot;
    const now = context.now();
    return runOwnerRuleDayReportCycle({
      root,
      now,
      rules: () => readReportedRules(root),
      ci: (day, rules) =>
        recordOwnerRuleCiResults({
          root,
          day,
          now,
          rules,
          ciChecks: () => readKnowledgeRuleCiChecks(root),
        }),
      actionChecks: (window) => readActionCheckRecords(root, window),
      judgmentCost: (day, entries) =>
        judgmentCostSection({
          root,
          day,
          entries,
          earlierReport: (earlier) => readOwnerRuleDayReport(root, earlier),
          scan: async (window) => scanSessionUsage(input.storage, window),
        }),
      ruleDeliveries: (day) =>
        ruleDeliverySection({
          day,
          earlierReport: (earlier) => readOwnerRuleDayReport(root, earlier),
          scan: (window) => readRuleDeliveries(root, window),
        }),
      sendBacks: (day, entries) =>
        ruleSendBackSection({ day, entries, read: (since) => readSendBackRecords(root, since) }),
    });
  });
  await beforeNextPart();
  // ADR-0744: no provider call; it writes rule profiles, so only the host that applies the rules.
  const ruleRepeats: OwnerTurnCaptureWorkResult["ruleRepeats"] =
    input.applyOwnerStatedInstructions === undefined
      ? { status: "not_rule_writer" }
      : ((await step("rule_repeats", () =>
          runOwnerRuleRepeatCycle({
            root: input.storage.paths.repositoryRoot,
            now: context.now(),
          }),
        )) ?? UNAVAILABLE);
  await beforeNextPart();
  // ADR-0761: no provider call and no forge read; it writes only this checkout's audit record.
  const denialEffects = await step("denial_effects", () =>
    runOwnerRuleDenialEffectCycle({ root: input.storage.paths.repositoryRoot, now: context.now() }),
  );
  await beforeNextPart();
  // ADR-0693 upkeep: no AI reads an agent's turn (ADR-0701).
  const agentMemory = await withProcessCostScope("agent_memory", async () =>
    runAgentMemoryUpkeep(context, (name, why) => {
      unkeptOutcomes[`agent_memory.${name}`] = why;
    }),
  ).catch((): AgentMemoryCycleResult => UNAVAILABLE);
  return {
    instructionCapture: instructionCapture ?? UNAVAILABLE,
    agentMemory,
    ruleScope: ruleScope ?? UNAVAILABLE,
    ruleEnforcement,
    turnJudgment: turnJudgment ?? UNAVAILABLE,
    ruleReport: ruleReport ?? UNAVAILABLE,
    ruleRepeats,
    denialEffects: denialEffects ?? UNAVAILABLE,
    deferredCalls,
    unkeptOutcomes,
  };
}

/**
 * One agent memory cycle. ADR-0542: transcript reading is the resident's, so the hook bundle never
 * loads the cycle's module. A cycle that throws, from its import or from a part outside its own
 * steps (opening the store, reading or settling a queued turn), is kept as the `cycle` step until a cycle runs through (owner rule rule_71ba2fb3).
 * Only a storage with no repository root, which has nowhere to keep it, throws to the caller.
 */
async function runAgentMemoryUpkeep(
  context: Parameters<typeof runAgentMemoryCycle>[0],
  unkept: AgentMemoryStepUnkept,
): Promise<AgentMemoryCycleResult> {
  const result = await runAgentMemoryStep({
    root: context.storage.paths.repositoryRoot,
    step: "cycle",
    now: context.now(),
    run: async () =>
      (await import("./agent-memory-cycle.js")).runAgentMemoryCycle(context, { unkept }),
    unkept,
  });
  return result ?? { status: "unavailable" };
}
