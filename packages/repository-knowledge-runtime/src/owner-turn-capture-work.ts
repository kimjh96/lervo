import type { ProjectStorage } from "@lervo/project-storage";
import { withProcessCostScope } from "@lervo/repository-knowledge";

import {
  runInstructionCaptureCycle,
  type InstructionCaptureCycleResult,
} from "./instruction-capture-stage.js";
import { OWNER_TURN_PARTS, type OwnerTurnPartName } from "./cycle-step-order.js";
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
import {
  runKnowledgeRuleReviewCycle,
  type KnowledgeRuleReviewCycleResult,
} from "./knowledge-rule-review-cycle.js";
import {
  runKnowledgeRuleScopeCycle,
  type KnowledgeRuleScopeCycleResult,
} from "./knowledge-rule-scope-cycle.js";
import type { OwnerRuleDayReportCycleResult } from "./owner-rule-day-report-cycle.js";
import { reportPreviousOwnerRuleDay } from "./owner-rule-day-report-sources.js";
import {
  runOwnerRuleDenialEffectCycle,
  type OwnerRuleDenialEffectCycleResult,
} from "./owner-rule-denial-effects.js";
import {
  runOwnerRuleRepeatCycle,
  type OwnerRuleRepeatCycleResult,
} from "./owner-rule-repeat-cycle.js";
import {
  drainOwnerRuleTurnRejudges,
  type OwnerRuleTurnRejudgeDrainResult,
} from "./owner-rule-turn-rejudge-drain.js";
import { pruneLeftPrivateWrites } from "./private-file-replace.js";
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
   * ADR-1068: the standing rules judged against each other and against what is true today. Only the
   * host that applies owner rules writes what it finds; another host's cycle says so.
   */
  ruleReview: KnowledgeRuleReviewCycleResult | { status: "not_rule_writer" };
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
  unkeptOutcomes: Partial<Record<UnkeptOutcomeStep, string>>;
}

type UnkeptOutcomeStep = OwnerTurnStep | `agent_memory.${AgentMemoryStep}`;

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

export interface OwnerTurnWorkInput {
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
  /**
   * Gets each of `unkeptOutcomes` as it happens: when the work gives way there is no result to carry
   * them, and a cycle that gives way after the work ended drops the result.
   */
  onUnkept?: (step: UnkeptOutcomeStep, why: string) => void;
}

/**
 * The parts of the owner-turn work. Each settles its own writes, so a cycle can end between any two,
 * and reads what it needs from what is stored, so it can run before the parts it usually follows.
 * It answers whether it did its work: false when it failed, and why is kept as that part's failure,
 * or when it found that it could not do any.
 */
export type OwnerTurnParts = Readonly<Record<OwnerTurnPartName, () => Promise<boolean>>>;

type PartResults = Omit<OwnerTurnCaptureWorkResult, "deferredCalls" | "unkeptOutcomes">;

/** The input a part's cycle shares with the others; every put-off provider call is counted there. */
function partContext(input: OwnerTurnWorkInput, deferredCalls: DeferredCalls) {
  return {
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
}

/**
 * ADR-0467 owner-turn work of one resident cycle on any host, owner or not: assess this host's
 * own queued turns under this host's delegation and budget, apply the owner rules stored, derive
 * the scope of owner rules that have none yet, and keep agents' memory current (ADR-0693, ADR-0701). It writes no repository
 * bytes, so it is not gated on the ADR-0466 convergence owner lease.
 * Each part fails closed on its own and never blocks convergence; its failure is kept until it next
 * succeeds (`runOwnerTurnStep`). `result` is null until every part ran.
 */
export function ownerTurnWork(input: OwnerTurnWorkInput): {
  parts: OwnerTurnParts;
  result(): OwnerTurnCaptureWorkResult | null;
} {
  const deferredCalls: DeferredCalls = {};
  const unkeptOutcomes: OwnerTurnCaptureWorkResult["unkeptOutcomes"] = {};
  const unkept = (step: UnkeptOutcomeStep, why: string) => {
    unkeptOutcomes[step] = why;
    input.onUnkept?.(step, why);
  };
  const context = partContext(input, deferredCalls);
  const root = () => input.storage.paths.repositoryRoot;
  const kept = <T>(
    name: OwnerTurnStep,
    run: () => Promise<T>,
    failed?: (value: T) => string | null,
  ) =>
    runOwnerTurnStep({
      root,
      step: name,
      now: context.now(),
      stopped: () => input.signal.aborted,
      run,
      failed,
      unkept: (why) => unkept(name, why),
    });
  // Each step runs in its own process cost scope under `owner_turns`, so a host log names the step
  // that spent the cycle's CPU (pli_97862789: 1,199 of 1,857 owner-turn CPU seconds had no step).
  const step: typeof kept = (name, run, failed) =>
    kept(name, () => withProcessCostScope(name, async () => run()), failed);
  const results: Partial<PartResults> = {};
  const settle = <Field extends keyof PartResults>(
    field: Field,
    /** Absent when the part failed. */
    value: PartResults[Field] | undefined,
    unavailable: PartResults[Field],
  ): boolean => {
    const settled = value ?? unavailable;
    results[field] = settled;
    // A part also answers so by itself, such as one that needs a knowledge store where there is none.
    return settled.status !== UNAVAILABLE.status;
  };
  const apply = input.applyOwnerStatedInstructions;
  // Only the host that applies the rules writes rule profiles (ADR-0743, ADR-0744) and what a
  // review of the rules finds (ADR-1068).
  const ofRuleWriter = <T>(run: () => Promise<T>): Promise<T | { status: "not_rule_writer" }> =>
    apply === undefined ? Promise.resolve({ status: "not_rule_writer" } as const) : run();
  const runs: OwnerTurnParts = {
    instruction_capture: async () => {
      const captured = await step("instruction_capture", () => runInstructionCaptureCycle(context));
      await step("agent_turn_cleanup", () => pruneExpiredAgentTurns(root(), context.now()));
      await step("private_write_cleanup", () => pruneLeftPrivateWrites(root(), context.now()));
      return settle("instructionCapture", captured, UNAVAILABLE);
    },
    apply_rules: async () => {
      if (apply === undefined) return true;
      const applied = await kept("apply_rules", () =>
        withProcessCostScope("owner_rules", async () => ({ rules: await apply() })),
      );
      const placementMarkUnkept = applied?.rules?.placementMarkUnkept;
      if (placementMarkUnkept !== undefined) unkept("placement_mark", placementMarkUnkept);
      return applied !== undefined;
    },
    // Rule lifecycle, "Deriving scope": a rule this cycle captured and applied is due in the same
    // cycle, through the path every earlier rule takes.
    rule_scope: async () =>
      settle(
        "ruleScope",
        await step("rule_scope", () => runKnowledgeRuleScopeCycle(context)),
        UNAVAILABLE,
      ),
    // ADR-0743: after scope, so a rule this cycle applied is placed through the same path as every
    // rule intake could not place.
    rule_enforcement: async () =>
      settle(
        "ruleEnforcement",
        await ofRuleWriter(() =>
          step(
            "rule_enforcement",
            () => runKnowledgeRuleEnforcementCycle(context),
            enforcementFailure,
          ),
        ),
        UNAVAILABLE,
      ),
    // ADR-1068: usually after every rule of this cycle is applied, so a review does not judge a
    // text that a capture already waiting here replaces.
    rule_review: async () =>
      settle(
        "ruleReview",
        await ofRuleWriter(() => step("rule_review", () => runKnowledgeRuleReviewCycle(context))),
        UNAVAILABLE,
      ),
    // ADR-0745: admitted while a turn runs, one call at a time, never spending the share. ADR-0773:
    // every due turn in the cycle, so the judged keep pace with the turns a team ends.
    turn_judgment: async () =>
      settle(
        "turnJudgment",
        await step("turn_judgment", () => drainOwnerRuleTurnRejudges(context)),
        UNAVAILABLE,
      ),
    // ADR-0743: no provider call, so it runs whether or not a turn runs. The day's CI jobs come from
    // the runs the resident read outside the cycle (ADR-0962); until then the report waits.
    rule_report: async () =>
      settle(
        "ruleReport",
        await step("rule_report", () => reportPreviousOwnerRuleDay(input.storage, context.now())),
        UNAVAILABLE,
      ),
    // ADR-0744: no provider call.
    rule_repeats: async () =>
      settle(
        "ruleRepeats",
        await ofRuleWriter(() =>
          step("rule_repeats", () => runOwnerRuleRepeatCycle({ root: root(), now: context.now() })),
        ),
        UNAVAILABLE,
      ),
    // ADR-0761: no provider call and no forge read; it writes only this checkout's audit record.
    denial_effects: async () =>
      settle(
        "denialEffects",
        await step("denial_effects", () =>
          runOwnerRuleDenialEffectCycle({ root: root(), now: context.now() }),
        ),
        UNAVAILABLE,
      ),
    // ADR-0693 upkeep: no AI reads an agent's turn (ADR-0701).
    agent_memory: async () => {
      const upkeep = await withProcessCostScope("agent_memory", async () =>
        runAgentMemoryUpkeep(context, (name, why) => unkept(`agent_memory.${name}`, why)),
      ).catch((): AgentMemoryCycleResult => UNAVAILABLE);
      return settle("agentMemory", upkeep, UNAVAILABLE);
    },
  };
  const { parts, allRan } = countedParts(runs);
  return {
    parts,
    result: () =>
      allRan() ? { ...(results as PartResults), deferredCalls, unkeptOutcomes } : null,
  };
}

/** The same parts, and whether each of them ran. */
function countedParts(runs: OwnerTurnParts): { parts: OwnerTurnParts; allRan(): boolean } {
  const ran = new Set<OwnerTurnPartName>();
  const parts = Object.fromEntries(
    OWNER_TURN_PARTS.map((name) => [
      name,
      async () => {
        const worked = await runs[name]();
        ran.add(name);
        return worked;
      },
    ]),
  ) as OwnerTurnParts;
  return { parts, allRan: () => ran.size === OWNER_TURN_PARTS.length };
}

/** Every part in its usual order, for a caller that runs the work as one step. */
export async function runOwnerTurnCaptureWork(
  input: OwnerTurnWorkInput & {
    /** ADR-0982: asked between the parts; once it answers true, the parts left stay due. */
    mustYield?: () => Promise<boolean>;
  },
): Promise<OwnerTurnCaptureWorkResult> {
  const work = ownerTurnWork(input);
  for (const [at, part] of OWNER_TURN_PARTS.entries()) {
    if (at > 0 && (await input.mustYield?.()) === true) throw upgradePreemptionError();
    await work.parts[part]();
  }
  return work.result()!;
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
