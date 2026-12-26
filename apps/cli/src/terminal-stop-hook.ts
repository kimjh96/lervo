import { hostOutcomeTask, observeHostContextOutcomes } from "@lervo/repository-context";
import { recordTurnGovernance } from "./turn-governance.js";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import type { TerminalHookFailureReason } from "@lervo/schemas";
import type {
  ParsedTerminalHookInput,
  PreparedTerminalTurnExpectation,
  TerminalLifecycleInspection,
  UnmanagedTerminalCoordinates,
} from "./terminal-hook-contract.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { CliIo } from "./types.js";
import { writeTerminalActivationReceipt } from "./terminal-activation-state.js";
import { launchDetachedKnowledgeWorker } from "./detached-knowledge-worker.js";
import { startStopKnowledgeWorker } from "./terminal-stop-knowledge-worker.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { TERMINAL_OBSERVATION_POLICY_VERSION } from "./terminal-event-coordinates.js";
import { inspectTerminalLifecycle } from "./terminal-lifecycle-inspection.js";
import { REPOSITORY_REPLICA_SERVICE_INSPECTION_FAILED } from "./terminal-repository-replica-service-inspection.js";
import { settleTerminalAgentTurn } from "./terminal-instruction-capture.js";
import { recordTerminalStageObservation } from "./terminal-stage-persistence.js";
import { recordObservedTerminalTurn } from "./terminal-turn-observation.js";
import {
  checkpointTerminalWorkspace,
  pauseTerminalWorkspace,
} from "./terminal-workspace-lifecycle.js";
import { launchTerminalTurnSettlements } from "./terminal-turn-settlement-lease.js";
import { answerStop } from "./terminal-stop-answer.js";
import { joinStopBlocks } from "./terminal-stop-decision.js";
import { endTurnRuleChecksAtStop } from "./terminal-turn-rules-stop.js";
import { isWorkstreamProblemCode } from "./workstream-problem.js";

/**
 * Knowledge inspections own every `*_inspection_failed` code except the replica service's, which
 * is a host lifecycle check; it keeps its own issue code and degrades the turn as a lifecycle
 * failure, never as skipped knowledge checks.
 */
function lifecycleFailureReason(
  issues: Array<{ code: string }>,
): TerminalHookFailureReason | undefined {
  if (
    issues.some(
      (issue) =>
        issue.code.endsWith("_inspection_failed") &&
        issue.code !== REPOSITORY_REPLICA_SERVICE_INSPECTION_FAILED,
    )
  )
    return "knowledge_inspection_failed";
  return issues.some(
    (issue) =>
      issue.code === REPOSITORY_REPLICA_SERVICE_INSPECTION_FAILED ||
      issue.code === "workstream_state_invalid" ||
      isWorkstreamProblemCode(issue.code),
  )
    ? "lifecycle_inspection_failed"
    : undefined;
}

/** A Stop's launch, within the hook's observation deadline, or one second when it has none. */
function launchWithin<T>(
  timing: TerminalStageObservationPort,
  launch: () => Promise<T>,
): Promise<T> {
  const deadline = timing.observationDeadlineMs ?? performance.now() + 1000;
  return withinTerminalDeadline(deadline, "stop_launch", launch);
}

/**
 * The knowledge work after a `Stop`: the turn's rule checks end (pli_c15a8772), then the workers
 * start that record them and the rest. ADR-0542: background work runs in the bound full CLI,
 * never in the hook runtime, and only where no host resident serves the checkout.
 */
async function launchKnowledgeWorkAfterStop(turn: {
  root: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  input: ParsedTerminalHookInput;
  timing: TerminalStageObservationPort;
  io: CliIo;
}): Promise<void> {
  const { root, executionRoot, provider, timing } = turn;
  const hookRuntime = process.env.LERVO_TERMINAL_HOOK_RUNTIME;
  await endTurnRuleChecksAtStop({
    workingDirectory: turn.io.cwd,
    provider,
    providerSessionId: turn.input.providerSessionId,
  });
  await launchWithin(timing, () => startStopKnowledgeWorker({ root, provider })).catch(
    () => "failed",
  );
  // Prepare the next compact prompt's knowledge snapshot after this turn's final bytes, and
  // (ADR-0687) observe which delivered rules this turn's transcript shows the model received.
  for (const args of hookRuntime === undefined ? [] : [["prefetch-context"], ["observe-knowledge"]])
    await launchWithin(timing, () =>
      launchDetachedKnowledgeWorker({ root: executionRoot, entry: hookRuntime!, args }),
    ).catch(() => false);
}

export async function completeTerminalHookTurn({
  root,
  executionRoot = root,
  coordinates,
  input,
  provider,
  contractId,
  occurredAt,
  expectation,
  timing,
  io,
  onRepositoryCaptured,
  reconciliationBlock = null,
  turnJudgment,
}: {
  /** The repository the turn's evidence, queues, and shared state belong to. */
  root: string;
  /** The checkout the session works in; a linked worktree differs from `root`. */
  executionRoot?: string;
  coordinates: UnmanagedTerminalCoordinates;
  input: ParsedTerminalHookInput;
  provider: TerminalIntegrationProvider;
  contractId: "lervo_terminal_hooks_v1" | "lervo_terminal_hooks_v2";
  occurredAt: string;
  expectation: PreparedTerminalTurnExpectation;
  timing: TerminalStageObservationPort;
  io: CliIo;
  /** ADR-0636: called once the turn's repository is captured; a served Stop may answer then. */
  onRepositoryCaptured?: () => void;
  /** Why the first `Stop` refuses the end of the turn, if it does: reconciliation or unbacked names. */
  reconciliationBlock?: string | null;
  /**
   * The turn's judgment against the owner rules (ADR-0738), running beside this; its reason joins
   * the block in the answer. The activation receipt records the other checks' result only.
   */
  turnJudgment?: Promise<string | null>;
}): Promise<number> {
  const lifecycle = await timing.measure("lifecycle_inspection", () =>
    inspectTerminalLifecycle(root, expectation, undefined, executionRoot, onRepositoryCaptured),
  );
  let failureReason: TerminalHookFailureReason | undefined = lifecycleFailureReason(
    lifecycle.issues,
  );
  let workspaceCheckpointEventId: string | null = null;
  if (
    lifecycle.status === "current" &&
    expectation.workspaceBinding?.executionKind === "worker" &&
    lifecycle.workspace !== null
  ) {
    await timing.measure("event_commit", async () => {
      try {
        const checkpoint = await checkpointTerminalWorkspace({
          root,
          inspection: lifecycle.workspace!,
          contextEventId: expectation.contextEventId,
          occurredAt,
        });
        workspaceCheckpointEventId = checkpoint.eventId;
        await pauseTerminalWorkspace({
          root,
          inspection: lifecycle.workspace!,
          checkpoint,
          occurredAt,
        });
      } catch {
        lifecycle.issues.push({
          code: "workspace_checkpoint_failed",
          command: "lervo workspace inspect --json",
        });
        lifecycle.status = "action_required";
        failureReason ??= "event_persistence_failed";
      }
    });
  }
  // ADR-0669: a turn already recorded without its Stop keeps that record, so this Stop adds no
  // observation, governance, or outcome; it still inspects and gates above and below.
  const observation =
    expectation.settledTurnEventId === undefined
      ? await recordStopObservation({
          root,
          executionRoot,
          provider,
          coordinates,
          input,
          lifecycle,
          workspaceCheckpointEventId,
          occurredAt,
          expectation,
          timing,
        })
      : null;
  await timing.measure("event_commit", () =>
    settleTerminalAgentTurn({
      root,
      provider,
      providerSessionId: input.providerSessionId,
      lastAssistantMessage: input.lastAssistantMessage,
      workspaceBinding: expectation.workspaceBinding,
      now: new Date(occurredAt),
    }).catch(() => {
      failureReason ??= "event_persistence_failed";
      return { capturePending: false };
    }),
  );
  await launchKnowledgeWorkAfterStop({ root, executionRoot, provider, input, timing, io });
  // A turn an earlier worker never settled: the session's next hook picks it up.
  await launchWithin(timing, () => launchTerminalTurnSettlements(root, executionRoot)).catch(
    () => false,
  );
  const workerBlocked =
    expectation.workspaceBinding?.executionKind === "worker" &&
    lifecycle.status === "action_required";
  const blockReason = workerBlocked ? workerBlockReason(lifecycle.issues) : reconciliationBlock;
  await timing.measure("event_commit", () =>
    writeTerminalActivationReceipt(root, {
      schemaVersion: 1,
      contractId,
      provider,
      hookEvent: input.event,
      result: blockReason === null ? "completion_allowed" : "completion_blocked",
      occurredAt,
      ...(observation === null
        ? { observationEventId: expectation.settledTurnEventId! }
        : {
            observationEventId: observation.eventId,
            referenceCount: observation.referenceCount,
            selectedCount: observation.selectedCount,
            pathMentionCount: observation.pathMentionCount,
          }),
    }),
  );
  await recordTerminalStageObservation({
    root,
    coordinates,
    observationId: expectation.observationId,
    hookEvent: input.event,
    timing,
    outcome: "completed",
    ...(failureReason === undefined ? {} : { failureReason }),
    policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
  });
  // The judgment's reason joins every block, a worker's included, so a turn it records as held
  // was told why. A served `Stop` hands the answer on and ends without waiting for it (ADR-0799).
  await answerStop(
    io,
    (turnJudgment ?? Promise.resolve(null)).then((held) => joinStopBlocks(blockReason, held)),
  );
  return 0;
}

/** Why a worker may not finish: its workspace isolation boundary is not current. */
function workerBlockReason(
  issues: Array<{ code: string; detail?: string; command: string }>,
): string {
  return [
    "Lervo blocked worker completion because this workspace isolation boundary is not current.",
    ...issues.map(
      (item) =>
        `${item.code}: ${item.detail === undefined ? "" : `${item.detail}; `}run ${item.command}, review the read-only plan, and apply the exact current plan with --apply; Lervo cross-checks it first.`,
    ),
    "Recover only this assignment workspace, then try to finish again; do not advance another workspace's global lifecycle.",
  ].join("\n");
}

/**
 * Records the turn this Stop observed, then what follows from its changed paths: the ADR-0552
 * governance check and the host context outcomes.
 */
async function recordStopObservation({
  root,
  executionRoot,
  provider,
  coordinates,
  input,
  lifecycle,
  workspaceCheckpointEventId,
  occurredAt,
  expectation,
  timing,
}: {
  root: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  coordinates: UnmanagedTerminalCoordinates;
  input: ParsedTerminalHookInput;
  lifecycle: TerminalLifecycleInspection;
  workspaceCheckpointEventId: string | null;
  occurredAt: string;
  expectation: PreparedTerminalTurnExpectation;
  timing: TerminalStageObservationPort;
}) {
  const observation = await timing.measure("event_commit", () =>
    recordObservedTerminalTurn({
      root,
      executionRoot,
      provider,
      coordinates,
      hookInput: input,
      lifecycle,
      workspaceCheckpointEventId,
      occurredAt,
      // A served Stop runs with the server's environment; it only locates the launch records.
      environment: process.env,
    }),
  );
  // ADR-0852, section 5: selected canon naming a changed path that the turn did not read before
  // editing it, or a change canon names made without a query, is shown next turn. A failure loses
  // only this observation, and the stage's own outcome records it as failed.
  await timing
    .measure("turn_governance", () =>
      recordTurnGovernance({
        root,
        session: coordinates.providerSessionDigest,
        turnKey: expectation.contextEventId,
        changes: observation.changes,
        selectedPaths: observation.consultedPaths,
        steps: observation.steps,
        query: observation.query,
        at: occurredAt,
      }),
    )
    .catch(() => undefined);
  await timing.measure("context_outcomes", async () => {
    // Outcomes read the changed files, so they observe each checkout that told them. A linked
    // worktree's own store selects no writer, so its outcomes stay unobserved until they can record
    // into `root`.
    for (const { checkout, paths } of observation.changes.told)
      await observeHostContextOutcomes({
        repositoryRoot: checkout,
        origin: "terminal",
        effects: "read_only",
        coordinates,
        task: hostOutcomeTask(
          "Inspect observed terminal outputs; original task acceptance is unavailable.",
          [...paths],
        ),
        artifacts: paths.map((path) => ({ kind: "repository" as const, path })),
      });
  });
  return observation;
}
