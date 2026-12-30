// ADR-1147: one pass of a judgment that runs beside the resident's full cycles, apart from when it
// runs. A pass asks the provider one question after another, and its admission row is held until this
// side has read the answer, so the resident gives the pass to a process whose event loop no cycle
// holds. When a pass runs, and what its result asks for next, stays with the resident.
import {
  openKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import type { DecisionComparisonRequest } from "@lervo/repository-knowledge";

import type { AgentMemoryCanonResult } from "./agent-memory-canon.js";
import type { AgentMemoryGroundResult } from "./agent-memory-ground.js";
import { runAgentMemoryStep, type AgentMemoryStep } from "./agent-memory-step-failures.js";
import type { DecisionComparisonPassResult } from "./decision-comparison-pass.js";
import { seenDecisionRequests } from "./decision-comparison-requests.js";
import { ResidentStepError } from "./failure.js";
import { foregroundWorkPending } from "./foreground-admission.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import { residentFailureCause } from "./resident-failure-cause.js";

/** What one pass of each judgment gives; the names are those its failures are told under. */
export interface ResidentJudgmentResults {
  /** ADR-0973; null when the store takes no write from this host, or a stop cut the pass short. */
  memory_canon: AgentMemoryCanonResult | null;
  /** ADR-1071; null as above. */
  memory_ground: AgentMemoryGroundResult | null;
  /**
   * ADR-1065, with the requests the pass read, so one that arrives later is told from them; null
   * when it read none.
   */
  decision_comparison: {
    result: DecisionComparisonPassResult;
    looked: readonly DecisionComparisonRequest[] | null;
  };
}
export type ResidentJudgmentKind = keyof ResidentJudgmentResults;

/** Whose judgment it is and which provider answers. It holds data only: it may cross a process. */
export interface ResidentJudgmentCall {
  repositoryRoot: string;
  provider: "codex" | "claude";
  executable?: string;
  admissionDirectory?: string;
}

export interface ResidentJudgmentControl {
  signal: AbortSignal;
  /** Told of a failure that did not end the pass. */
  onFailure: (error: unknown) => void;
}

/** Runs one pass and gives its result, or fails as the pass did. */
export type RunResidentJudgment = <Kind extends ResidentJudgmentKind>(
  kind: Kind,
  call: ResidentJudgmentCall,
  control: ResidentJudgmentControl,
) => Promise<ResidentJudgmentResults[Kind]>;

type JudgeMemory<Result> = (
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
) => Promise<Result>;

/**
 * A pass over agents' memory: it opens the project's store, and keeps the step's failure where the
 * owner and agents see it.
 */
async function memoryPass<Result>(
  context: InstructionCaptureContext,
  control: ResidentJudgmentControl,
  step: Extract<AgentMemoryStep, "canon" | "ground">,
  judge: JudgeMemory<Result>,
): Promise<Result | null> {
  const root = context.storage.paths.repositoryRoot;
  const pass = async () => {
    const store = await openKnowledgeStoreStorage(root);
    try {
      return agentMemoryWritable(store) ? await judge(context, store) : null;
    } finally {
      await store.close();
    }
  };
  let failure: { error: unknown } | null = null;
  const result = await runAgentMemoryStep({
    root,
    step,
    now: new Date(),
    run: () =>
      pass().catch((error: unknown) => {
        // What a stop cut short is no failure of the step.
        if (control.signal.aborted) return null;
        failure = { error };
        throw error;
      }),
    unkept: (kept, _why, error) =>
      control.onFailure(
        new ResidentStepError(
          "agent_memory_step_unkept",
          kept,
          residentFailureCause(error) ?? undefined,
        ),
      ),
  });
  if (failure !== null) throw (failure as { error: unknown }).error;
  return result ?? null;
}

type JudgmentPasses = {
  [Kind in ResidentJudgmentKind]: (
    context: InstructionCaptureContext,
    control: ResidentJudgmentControl,
  ) => Promise<ResidentJudgmentResults[Kind]>;
};

/** Each judgment is loaded only here, so the hook bundle never carries one (ADR-0542). */
const PASSES: JudgmentPasses = {
  memory_canon: (context, control) =>
    memoryPass(context, control, "canon", async (...judged) => {
      const { checkAgentMemoryAgainstCanon } = await import("./agent-memory-canon.js");
      return await checkAgentMemoryAgainstCanon(...judged);
    }),
  memory_ground: (context, control) =>
    memoryPass(context, control, "ground", async (...judged) => {
      const { judgeMemoryGround } = await import("./agent-memory-ground.js");
      return await judgeMemoryGround(...judged);
    }),
  async decision_comparison(context) {
    const { runDecisionComparisonPass } = await import("./decision-comparison-pass.js");
    const seen = seenDecisionRequests();
    const result = await runDecisionComparisonPass(context, seen);
    return { result, looked: seen.looked() };
  },
};

/** The judgments of the checkout whose storage this process holds open. */
export function residentJudgmentsIn(storage: ProjectStorage): RunResidentJudgment {
  return (kind, call, control) =>
    PASSES[kind](
      {
        storage,
        provider: call.provider,
        ...(call.executable === undefined ? {} : { executable: call.executable }),
        ...(call.admissionDirectory === undefined
          ? {}
          : { admissionDirectory: call.admissionDirectory }),
        signal: control.signal,
        liveWorkPending: foregroundWorkPending(storage.paths.repositoryRoot),
        now: () => new Date(),
      },
      control,
    );
}

/** One pass for a resident, where its composition runs them; its failures keep the pass's name. */
export function residentJudgment<Kind extends ResidentJudgmentKind>(
  worker: AutonomousKnowledgeWorkerInput,
  kind: Kind,
  signal: AbortSignal,
): Promise<ResidentJudgmentResults[Kind]> {
  const { storage, provider, executable, admissionDirectory } = worker;
  const judge = worker.judge ?? residentJudgmentsIn(storage);
  return judge(
    kind,
    {
      repositoryRoot: storage.paths.repositoryRoot,
      provider,
      ...(executable === undefined ? {} : { executable }),
      ...(admissionDirectory === undefined ? {} : { admissionDirectory }),
    },
    { signal, onFailure: (error) => worker.onFailure(error, kind) },
  );
}
