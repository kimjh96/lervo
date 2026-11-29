import { randomBytes } from "node:crypto";

import { nodeFleetPredecessorRepositoryRoot } from "@lervo/repository-registry";

import {
  applyNodeFleetOnboarding,
  failNodeFleetApply,
  NodeFleetApplyError,
  type NodeFleetApplyPorts,
  type NodeFleetApplyReceipt,
} from "./node-fleet-apply.js";
import type { DescribeInstalledNodeLauncher } from "./node-fleet-runtime-material.js";
import { noticeEffect } from "./effect-notice.js";
import type { EventHead } from "./node-history-move-copy.js";
import {
  NODE_HISTORY_MOVE_READINESS_LIMIT_MS,
  planNodeHistoryMove,
  type NodeHistoryMoveSubject,
} from "./node-history-move-plan.js";
import {
  NodeHistoryMove,
  type NodeHistoryMoveCarryPorts,
  type NodeHistoryMoveTimings,
} from "./node-history-move-transition.js";
import { prepareNodeRepositoryRootMove } from "./node-repository-root-move.js";

export interface NodeHistoryMoveReceipt {
  schemaVersion: 1;
  operation: "node_history_move";
  planId: string;
  moveId: string;
  head: EventHead | null;
  casStaging: Awaited<ReturnType<NodeHistoryMove["stageCas"]>>;
  timings: NodeHistoryMoveTimings & { stagingMs: number; totalMs: number };
  node: NodeFleetApplyReceipt;
}

/**
 * ADR-0679: carries the registered Node's event history into this checkout and moves the Node here
 * in one service transition. Every failure before the registry records the move undoes it; the
 * receipt's `head` is the old checkout's head, now this checkout's.
 */
export async function applyNodeHistoryMove(input: {
  subject: () => Promise<NodeHistoryMoveSubject>;
  planId: string;
  homeDirectory?: string;
  ports?: NodeFleetApplyPorts;
  describeLauncher?: DescribeInstalledNodeLauncher;
  readinessLimitMs?: number;
  clock?: () => number;
  carry?: Partial<NodeHistoryMoveCarryPorts>;
}): Promise<NodeHistoryMoveReceipt> {
  const clock = input.clock ?? (() => performance.now());
  const startedAt = clock();
  const subject = await input.subject();
  const plan = await planNodeHistoryMove(subject, input.carry?.scanWriters);
  if (plan.planId !== input.planId)
    failNodeFleetApply(
      "node_history_move_plan_stale",
      "The history move plan changed before apply.",
    );
  if (plan.outcome !== "ready")
    failNodeFleetApply(
      "node_history_move_blocked",
      `The history move is blocked: ${plan.blockers.map((blocker) => blocker.code).join(", ")}.`,
    );
  const targetRoot = subject.plan.desired.repositoryRoot;
  const move = new NodeHistoryMove({
    moveId: `hmv_${randomBytes(6).toString("hex")}`,
    projectId: plan.projectId,
    sourceRoot: nodeFleetPredecessorRepositoryRoot(subject.plan),
    targetRoot,
    clock,
    ...(input.carry === undefined ? {} : { carry: input.carry }),
  });
  const prepared = await prepareNodeRepositoryRootMove(
    subject.configPath,
    subject.plan,
    subject.stage.repositoryRootMove!,
    "carried",
  );
  try {
    const casStaging = await move.stageCas();
    const stagingMs = Math.round(clock() - startedAt);
    const node = await moveNode(move, subject, prepared.configurationSource, input);
    await move.finish(targetRoot);
    // Invariant 10: the effect is reported after the fact, with the command that undoes its hold.
    await noticeEffect({
      repositoryRoot: targetRoot,
      effect: "node_history_move",
      subject: move.input.moveId,
      targets: [plan.planId, ...(plan.source.head === null ? [] : [plan.source.head.eventHash])],
      reason: `The Node moved here with ${plan.source.head?.seq ?? 0} event records carried from its previous checkout; this checkout's own store was quarantined, not merged.`,
      reviewers: ["post_apply_verification"],
      verdict: "The carried head, chain integrity, and named artifacts matched the source.",
      undo: `lervo repository node move-history restore --root ${JSON.stringify(move.input.sourceRoot)} --write`,
    });
    return {
      schemaVersion: 1,
      operation: "node_history_move",
      planId: plan.planId,
      moveId: move.input.moveId,
      head: plan.source.head,
      casStaging,
      timings: { ...move.timings(), stagingMs, totalMs: Math.round(clock() - startedAt) },
      node,
    };
  } finally {
    await prepared.cleanup();
  }
}

async function moveNode(
  move: NodeHistoryMove,
  subject: NodeHistoryMoveSubject,
  configurationSource: string,
  input: Parameters<typeof applyNodeHistoryMove>[0],
): Promise<NodeFleetApplyReceipt> {
  try {
    return await applyNodeFleetOnboarding({
      plan: subject.plan,
      configPath: subject.configPath,
      configurationSource,
      allowHubUnavailableReadiness: true,
      participant: move.participant(input.readinessLimitMs ?? NODE_HISTORY_MOVE_READINESS_LIMIT_MS),
      ...(subject.pathDirectories === undefined
        ? {}
        : { pathDirectories: subject.pathDirectories }),
      ...(input.homeDirectory === undefined ? {} : { homeDirectory: input.homeDirectory }),
      ...(input.ports === undefined ? {} : { ports: input.ports }),
      ...(input.describeLauncher === undefined ? {} : { describeLauncher: input.describeLauncher }),
    });
  } catch (error) {
    // An unverified service state may still run the replacement in the target, so the target is
    // left for `restore` once the service is recovered; the source is released in every case.
    const unknown = (error as { code?: unknown }).code === "service_upgrade_unknown";
    await (unknown ? move.releaseSource() : move.rollback()).catch((rollbackError: unknown) => {
      move.rollbackFailure ??= rollbackError;
    });
    if (move.rollbackFailure !== undefined)
      throw new NodeFleetApplyError(
        "node_history_move_rollback_failed",
        "The history move failed and could not be fully undone. Run `lervo repository node move-history restore` in both checkouts.",
        { cause: new AggregateError([error, move.rollbackFailure]) },
      );
    throw error;
  }
}
