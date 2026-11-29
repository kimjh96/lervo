import { createHash } from "node:crypto";
import { access, constants, lstat, stat, statfs } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import {
  nodeFleetPredecessorRepositoryRoot,
  type NodeFleetOnboardingPlan,
} from "@lervo/repository-registry";

import { listCasObjects, readEventHead, type EventHead } from "./node-history-move-copy.js";
import {
  classifySourceStore,
  quarantinedTargetEntries,
  storeMoveMarker,
} from "./node-history-move-layout.js";
import { compareNodeRootMoveStores } from "./node-repository-root-move-stores.js";
import {
  scanStaleEventWriters,
  staleWriterRefusal,
  type ScanStaleEventWriters,
  type StaleEventWriterScan,
} from "./node-history-move-writer-scan.js";
import type { NodeUpgradeStage } from "./upgrade-node-stage.js";

/** What a history move acts on: the ADR-0672 move plan and the Node stage inspected for it. */
export interface NodeHistoryMoveSubject {
  plan: NodeFleetOnboardingPlan;
  configPath: string;
  stage: NodeUpgradeStage;
  pathDirectories?: string[];
  /** Whether the registered Node is ready at the checkout it leaves. */
  nodeReady: boolean;
}

export interface NodeHistoryMoveBlocker {
  code: string;
  message: string;
}

/** Read-only and path-free: what `apply` will carry, quarantine, and need. */
export interface NodeHistoryMovePlan {
  schemaVersion: 1;
  operation: "node_history_move_plan";
  planId: string;
  outcome: "ready" | "blocked";
  projectId: string;
  nodeId: string;
  node: Pick<NodeUpgradeStage, "planId" | "reason" | "runtimeVersion" | "repositoryRootMove">;
  source: {
    head: EventHead | null;
    eventDatabaseBytes: number;
    cas: { objects: number; bytes: number };
    carried: string[];
    kept: string[];
  };
  target: { head: EventHead | null; quarantined: string[] };
  space: { requiredBytes: number; availableBytes: number };
  readinessLimitSeconds: number;
  /** ADR-0680: live writers whose code ignores the marker, by pid, kind, and CLI version. */
  writers: StaleEventWriterScan;
  blockers: NodeHistoryMoveBlocker[];
}

export const NODE_HISTORY_MOVE_READINESS_LIMIT_MS = 180_000;
/** Room for SQLite's write-ahead log and the staging copies beside the measured bytes. */
const SPACE_MARGIN = 1.1;

const sha256 = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

async function bytesOf(path: string): Promise<number> {
  return (await stat(path).catch(() => null))?.size ?? 0;
}

async function headOf(root: string): Promise<EventHead | null> {
  const database = resolveProjectPaths(root).eventDatabase;
  if ((await lstat(database).catch(() => null)) === null) return null;
  return readEventHead(database);
}

async function casBytes(casRoot: string, excluding?: Map<string, number>) {
  let bytes = 0;
  let objects = 0;
  for (const hash of (await listCasObjects(casRoot)).keys()) {
    if (excluding?.has(hash)) continue;
    objects += 1;
    bytes += await bytesOf(resolve(casRoot, "sha256", hash.slice(0, 2), hash.slice(2)));
  }
  return { objects, bytes };
}

async function quarantinePossible(root: string): Promise<boolean> {
  const lervo = resolveProjectPaths(root).lervoRoot;
  const metadata = await lstat(lervo).catch(() => null);
  if (metadata === null || !metadata.isDirectory() || metadata.isSymbolicLink()) return false;
  if (process.getuid !== undefined && metadata.uid !== process.getuid()) return false;
  return access(lervo, constants.W_OK).then(
    () => true,
    () => false,
  );
}

function nodeBlockers(subject: NodeHistoryMoveSubject): NodeHistoryMoveBlocker[] {
  if (subject.plan.registry.reconciliation !== "move")
    return [
      {
        code: "node_history_move_not_a_move",
        message:
          "The project's Node is not registered at another checkout of this project, so there is no history to carry.",
      },
    ];
  const blockers: NodeHistoryMoveBlocker[] = [];
  if (subject.stage.repositoryRootMove === undefined)
    blockers.push(
      {
        code: "node_history_move_node_not_movable",
        message: `The Node cannot move to this checkout (${subject.stage.reason}).`,
      },
      ...(subject.stage.blockers ?? []),
    );
  if (!subject.nodeReady)
    blockers.push({
      code: "node_history_move_node_unhealthy",
      message:
        "The registered Node is not ready at the checkout it would leave, so its history is not carried now.",
    });
  return blockers;
}

async function storeBlockers(
  sourceRoot: string,
  targetRoot: string,
  projectId: string,
  unrecognized: string[],
): Promise<NodeHistoryMoveBlocker[]> {
  const blockers: NodeHistoryMoveBlocker[] = [];
  const comparison = await compareNodeRootMoveStores({
    fromRoot: sourceRoot,
    toRoot: targetRoot,
    projectId,
  });
  if (comparison === "contained")
    blockers.push({
      code: "node_history_move_not_needed",
      message:
        "This checkout's event store already holds every record of the registered checkout; `lervo upgrade` moves the Node.",
    });
  if (comparison === "unreadable")
    blockers.push({
      code: "node_history_move_store_unreadable",
      message: "The two checkouts' event stores could not be read and compared.",
    });
  if (storeMoveMarker(sourceRoot) !== null || storeMoveMarker(targetRoot) !== null)
    blockers.push({
      code: "node_history_move_marker_present",
      message:
        "A history move marker is already present in one of the checkouts. Finish or restore that move first.",
    });
  if (unrecognized.length > 0)
    blockers.push({
      code: "node_history_move_store_unrecognized",
      message: `The registered checkout's data directory holds entries this release has no carry rule for: ${unrecognized.join(", ")}.`,
    });
  if (!(await quarantinePossible(targetRoot)))
    blockers.push({
      code: "node_history_move_quarantine_unavailable",
      message: "This checkout's `.lervo` directory cannot hold a quarantined store.",
    });
  return blockers;
}

/** Read-only on both checkouts. The plan ID covers what apply must find unchanged. */
export async function planNodeHistoryMove(
  subject: NodeHistoryMoveSubject,
  scanWriters: ScanStaleEventWriters = scanStaleEventWriters,
): Promise<NodeHistoryMovePlan> {
  const sourceRoot = nodeFleetPredecessorRepositoryRoot(subject.plan);
  const targetRoot = subject.plan.desired.repositoryRoot;
  const { projectId, nodeId } = subject.plan.desired;
  const layout = await classifySourceStore(sourceRoot);
  const sourcePaths = resolveProjectPaths(sourceRoot);
  const targetCas = await listCasObjects(resolveProjectPaths(targetRoot).cas);
  const eventDatabaseBytes =
    (await bytesOf(sourcePaths.eventDatabase)) +
    (await bytesOf(`${sourcePaths.eventDatabase}-wal`));
  const cas = await casBytes(sourcePaths.cas);
  const missingCas = await casBytes(sourcePaths.cas, targetCas);
  const targetCasBytes = (await casBytes(resolveProjectPaths(targetRoot).cas)).bytes;
  const requiredBytes = Math.ceil(
    (eventDatabaseBytes + missingCas.bytes + targetCasBytes) * SPACE_MARGIN,
  );
  const fileSystem = await statfs(resolveProjectPaths(targetRoot).lervoRoot);
  const availableBytes = Number(fileSystem.bavail) * Number(fileSystem.bsize);
  const blockers = [
    ...nodeBlockers(subject),
    ...(await storeBlockers(sourceRoot, targetRoot, projectId, layout.unrecognized)),
  ];
  // The Node being moved runs old code too; the move stops it before it writes a marker.
  const writers = await scanWriters({
    roots: [sourceRoot, targetRoot],
    exclude: { nodeConfigPath: subject.configPath },
  });
  const writerRefusal = staleWriterRefusal(writers);
  if (writerRefusal !== null) blockers.push(writerRefusal);
  if (availableBytes < requiredBytes)
    blockers.push({
      code: "node_history_move_space_insufficient",
      message: `This checkout's file system has ${availableBytes} bytes free; the carry needs ${requiredBytes}.`,
    });
  const { stage } = subject;
  const planId = sha256(
    JSON.stringify({
      schemaVersion: 1,
      projectId,
      nodeId,
      sourceRoot: sha256(sourceRoot),
      targetRoot: sha256(targetRoot),
      node: [
        stage.planId,
        stage.repositoryRootMove,
        stage.desiredServiceHash,
        stage.runtimeBuildHash,
      ],
      carried: layout.carried,
    }),
  );
  return {
    schemaVersion: 1,
    operation: "node_history_move_plan",
    planId,
    outcome: blockers.length === 0 ? "ready" : "blocked",
    projectId,
    nodeId,
    node: {
      planId: stage.planId,
      reason: stage.reason,
      runtimeVersion: stage.runtimeVersion,
      ...(stage.repositoryRootMove === undefined
        ? {}
        : { repositoryRootMove: stage.repositoryRootMove }),
    },
    source: {
      head: await headOf(sourceRoot),
      eventDatabaseBytes,
      cas,
      carried: layout.carried,
      kept: layout.kept,
    },
    target: {
      head: await headOf(targetRoot),
      quarantined: await quarantinedTargetEntries(targetRoot),
    },
    space: { requiredBytes, availableBytes },
    readinessLimitSeconds: NODE_HISTORY_MOVE_READINESS_LIMIT_MS / 1_000,
    writers,
    blockers,
  };
}
