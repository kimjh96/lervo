import { loadavg } from "node:os";

import {
  writerEventSchemaVersion,
  knowledgeConvergenceEventSchemaVersion,
} from "@lervo/event-contract";
import { applyStoredInstructionCandidates } from "./durable-instruction-auto-apply.js";
import {
  localBaseKeeper,
  runAutonomousKnowledgeWorker,
  createChangeReviewHost,
  admittedBackgroundContext,
  residentActivity,
  startAutonomousKnowledgeWorker,
  type ConvergenceOwnerVerdict,
  noCapabilityJsonInvocationStrategy,
} from "@lervo/repository-knowledge-runtime";

import {
  createKnowledgeConvergenceContinuity,
  createKnowledgeConvergenceOwnership,
} from "./knowledge-convergence-ownership.js";
import { CommandUsageError, errorCode, writeCommandError } from "./command-error-output.js";
import {
  knowledgeWorkerFailureLine,
  type HostResidentFailureSubject,
} from "./knowledge-worker-failure.js";
import { untilTerminated } from "./process-termination.js";
import { asCliResident } from "./cli-resident-record.js";
import { recordedRefresh } from "./repository-health-refresh-record.js";
import { residentLogConditions } from "./resident-log-conditions.js";
import { residentDecisionComparisonLine } from "./resident-decision-comparison-line.js";
import { residentMemoryCheckLine } from "./resident-memory-check-line.js";
import { residentMemoryGroundLine } from "./resident-memory-ground-line.js";
import {
  residentLogStamper,
  stampedTextLine,
  type ResidentLogStamp,
} from "./resident-log-stamp.js";
import { slowJudgmentLine } from "./slow-judgment-line.js";
import { slowProjectionLine } from "./slow-projection-line.js";
import type { StartResidentJudgments } from "./resident-judgment-process.js";
import type { StartResidentProjections } from "./resident-projection-process.js";
import { readCliPackageVersion } from "./version-command.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";

import { openProjectStorage } from "@lervo/project-storage";
import type {
  RepositoryKnowledgeJobOutcome,
  RepositoryKnowledgeWorkerHost,
} from "@lervo/repository-knowledge";
import {
  runRepositoryKnowledgeWorker,
  type RepositoryKnowledgeWorkerProvider as Provider,
} from "@lervo/repository-knowledge-compiler";

export async function runKnowledgeWorker(input: {
  root: string;
  provider: Provider;
  maximumJobs?: number;
  openStorage?: typeof openProjectStorage;
  host?: RepositoryKnowledgeWorkerHost;
}): Promise<
  | { status: "processed"; outcomes: RepositoryKnowledgeJobOutcome[] }
  | { status: "busy" }
  | { status: "waiting_owner"; owner: ConvergenceOwnerVerdict }
> {
  const storage = await (input.openStorage ?? openProjectStorage)(input.root);
  try {
    if (
      writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
        knowledgeConvergenceEventSchemaVersion &&
      input.host === undefined
    ) {
      const ownership = createKnowledgeConvergenceOwnership(storage, input.provider);
      await createKnowledgeConvergenceContinuity(storage)
        .reconcile()
        .catch(() => undefined);
      return await runAutonomousKnowledgeWorker({
        storage,
        owner: () => ownership.observe(),
        applyOwnerStatedInstructions: () =>
          applyStoredInstructionCandidates({
            repositoryRoot: storage.paths.repositoryRoot,
            now: () => new Date(),
          }),
        workerId: `cli-${process.pid}`,
        provider: input.provider,
        ...(input.maximumJobs === undefined
          ? {}
          : { maximumStages: Math.min(8, input.maximumJobs) }),
      });
    }
    const selected =
      input.host === undefined
        ? await admittedBackgroundContext({ storage, provider: input.provider })
        : null;
    return await runRepositoryKnowledgeWorker({
      repositoryRoot: storage.paths.repositoryRoot,
      events: storage.events,
      artifacts: storage.artifacts,
      workerId: `cli-${process.pid}`,
      strategy: noCapabilityJsonInvocationStrategy(input.provider),
      host:
        input.host ??
        createChangeReviewHost({
          ...selected!,
          signal: new AbortController().signal,
          liveWorkPending: async () => false,
        }),
      ...(input.maximumJobs === undefined ? {} : { maximumJobs: input.maximumJobs }),
    });
  } finally {
    await storage.close();
  }
}

const usage =
  "Usage: lervo knowledge worker <--once|--watch> --provider <claude|codex>\n       lervo knowledge worker --watch --host [--provider <claude|codex>] [--config <absolute-path>]";

/** `lervo knowledge worker --once --provider <claude|codex>` */
export async function runKnowledgeWorkerCommand(
  args: readonly string[],
  io: { cwd: string; stdout(message: string): void; stderr(message: string): void },
  /**
   * The full CLI refreshes the core health projection each watch cycle, in a process of its own
   * (pli_6f743315) that this command ends. One-shot cycles
   * leave that projection to their resident. No worker implementation enters the hook bundle.
   */
  options: {
    startProjections?: StartResidentProjections;
    /** Likewise the judgments beside the cycles (ADR-1147). */
    startJudgments?: StartResidentJudgments;
    /** Who and when each watch line names; the process's own time, pid and CLI version by default. */
    stamp?: () => ResidentLogStamp;
    /** The host's load averages each failure line reads; `os.loadavg` by default. */
    readLoad?: () => readonly number[];
  } = {},
): Promise<number> {
  const provider = args.includes("--provider") ? args[args.indexOf("--provider") + 1] : undefined;
  if (
    (!args.includes("--once") && !args.includes("--watch")) ||
    (provider !== "claude" && provider !== "codex")
  ) {
    writeCommandError(io, new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.wrongWorkerLine), {
      usage,
    });
    return 1;
  }
  const stamp =
    options.stamp ??
    residentLogStamper({
      now: () => new Date(),
      pid: process.pid,
      readVersion: readCliPackageVersion,
    });
  try {
    if (args.includes("--watch")) {
      const storage = await openProjectStorage(io.cwd);
      const activity = residentActivity();
      const conditions = () =>
        residentLogConditions({ readLoad: options.readLoad ?? loadavg, readCycles: activity.read });
      const projections = options.startProjections?.((slow) =>
        io.stderr(slowProjectionLine(slow, stamp(), conditions())),
      );
      const judgments = options.startJudgments?.((slow) =>
        io.stderr(slowJudgmentLine(slow, stamp(), conditions())),
      );
      const root = storage.paths.repositoryRoot;
      const onFailure = (error: unknown, subject: HostResidentFailureSubject) =>
        io.stderr(knowledgeWorkerFailureLine(error, root, stamp(), conditions(), subject));
      const refresh =
        projections &&
        recordedRefresh(projections.refresh, (_root, error) =>
          onFailure(error, "health_refresh_record"),
        );
      const stop = startAutonomousKnowledgeWorker({
        activity,
        storage,
        workerId: `cli-${process.pid}`,
        provider,
        judge: judgments?.judge,
        ownership: createKnowledgeConvergenceOwnership(storage, provider),
        continuity: createKnowledgeConvergenceContinuity(storage),
        applyOwnerStatedInstructions: () =>
          applyStoredInstructionCandidates({
            repositoryRoot: storage.paths.repositoryRoot,
            now: () => new Date(),
          }),
        keepLocalBase: localBaseKeeper(storage.paths.repositoryRoot),
        ...(refresh === undefined
          ? {}
          : { refreshHealth: (movedAt, ended) => refresh(root, movedAt, ended) }),
        onCycle: (result) => io.stdout(`${JSON.stringify({ ...stamp(), result })}\n`),
        onMemoryCheck: (result) =>
          io.stdout(
            residentMemoryCheckLine({
              stamp: stamp(),
              repositoryRoot: storage.paths.repositoryRoot,
              result,
              conditions: conditions(),
            }),
          ),
        onDecisionComparison: (result) =>
          io.stdout(
            residentDecisionComparisonLine({
              stamp: stamp(),
              repositoryRoot: storage.paths.repositoryRoot,
              result,
              conditions: conditions(),
            }),
          ),
        onMemoryGround: (result) =>
          io.stdout(
            residentMemoryGroundLine({
              stamp: stamp(),
              repositoryRoot: storage.paths.repositoryRoot,
              result,
              conditions: conditions(),
            }),
          ),
        onFailure,
      });
      try {
        await asCliResident("knowledge_worker", untilTerminated);
      } finally {
        await stop();
        projections?.stop();
        judgments?.stop();
        await storage.close();
      }
      return 0;
    }
    io.stdout(`${JSON.stringify(await runKnowledgeWorker({ root: io.cwd, provider }))}\n`);
    return 0;
  } catch (error) {
    io.stderr(
      stampedTextLine(
        stamp(),
        `${errorCode(error, "knowledge_worker_failed")}: Knowledge worker failed. ${error instanceof Error ? error.message : "unknown"}\n`,
      ),
    );
    return 1;
  }
}

export { launchDetachedKnowledgeWorker } from "./detached-knowledge-worker.js";
