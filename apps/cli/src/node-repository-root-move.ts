import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  nodeFleetPredecessorRepositoryRoot,
  type NodeFleetOnboardingPlan,
} from "@lervo/repository-registry";

import { backUpNodeConfig, writeExclusiveFile } from "./node-config-backup.js";
import { failNodeFleetApply } from "./node-fleet-apply-contract.js";
import { compareNodeRootMoveStores } from "./node-repository-root-move-stores.js";

/**
 * ADR-0672 part of the repository Node upgrade stage: the configuration bytes the running Node
 * read and the bytes that name the new checkout. Hashes only; the plan never carries paths.
 */
export interface NodeRepositoryRootMoveStage {
  sourceHash: string;
  movedHash: string;
}

/** Why a move plan cannot apply; nothing is changed in either case. */
export type NodeRepositoryRootMoveBlock =
  | "node_repository_root_move_blocked"
  | "node_root_move_store_diverged"
  | "node_root_move_store_unreadable";

export type NodeRepositoryRootMoveInspection =
  | { kind: "ready"; stage: NodeRepositoryRootMoveStage }
  | {
      kind: "blocked";
      reason: NodeRepositoryRootMoveBlock;
      blockers?: Array<{ code: string; message: string }>;
    };

type NodeRootMoveStoreBlock = Exclude<
  NodeRepositoryRootMoveBlock,
  "node_repository_root_move_blocked"
>;

/** Fixed, path-free explanations of a move the two checkouts' event stores refuse. */
const STORE_BLOCK_MESSAGES: Record<NodeRootMoveStoreBlock, string> = {
  node_root_move_store_diverged:
    "The checkout this repository's Node is registered at holds event records that this checkout's store does not. Moving the Node would leave them behind, so it keeps running at the registered checkout. Reconcile the two stores, then rerun `lervo upgrade`.",
  node_root_move_store_unreadable:
    "The event stores of the registered checkout and this checkout could not be compared, so the Node keeps running at the registered checkout.",
};

/** An owner-only candidate the guarded service transition applies while the Node is stopped. */
export interface PreparedNodeRepositoryRootMove {
  backupPath: string;
  configurationSource: string;
  cleanup(): Promise<void>;
}

/**
 * `compare`: ADR-0676, the new root's store must already hold every record of the old one.
 * `carried`: ADR-0681, the history move carries the old store inside the same transition.
 */
export type NodeRootMoveStoreRule = "compare" | "carried";

export const NODE_CONFIG_ROOT_MOVE_BACKUP_INFIX = ".pre-root-move";
const MAXIMUM_CONFIG_BYTES = 1_048_576;

const sha256 = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

async function readConfig(path: string): Promise<string | null> {
  const metadata = await lstat(path).catch(() => null);
  if (
    metadata === null ||
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size > MAXIMUM_CONFIG_BYTES
  )
    return null;
  return readFile(path, "utf8").catch(() => null);
}

/** Null unless the configuration still names the registered root the plan moves away from. */
async function moveCandidate(
  configPath: string,
  plan: NodeFleetOnboardingPlan,
): Promise<{ original: string; moved: string; stage: NodeRepositoryRootMoveStage } | null> {
  if (plan.registry.reconciliation !== "move") return null;
  const original = await readConfig(configPath);
  if (original === null) return null;
  let config: unknown;
  try {
    config = JSON.parse(original);
  } catch {
    return null;
  }
  if (
    config === null ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    typeof (config as { repositoryRoot?: unknown }).repositoryRoot !== "string"
  )
    return null;
  const named = resolve(dirname(configPath), (config as { repositoryRoot: string }).repositoryRoot);
  const physical = await realpath(named).catch(() => null);
  if (physical !== nodeFleetPredecessorRepositoryRoot(plan)) return null;
  // Spreading keeps every other field and the key order; only the root's value changes.
  const moved = `${JSON.stringify(
    { ...(config as object), repositoryRoot: plan.desired.repositoryRoot },
    null,
    2,
  )}\n`;
  return { original, moved, stage: { sourceHash: sha256(original), movedHash: sha256(moved) } };
}

/**
 * A move is refused unless the new checkout's store already holds every event record of the old
 * one, because the restarted Node reads only the new root's store and would leave them behind.
 */
async function storeBlock(
  plan: NodeFleetOnboardingPlan,
  rule: NodeRootMoveStoreRule,
): Promise<NodeRootMoveStoreBlock | null> {
  if (rule === "carried") return null;
  const comparison = await compareNodeRootMoveStores({
    fromRoot: nodeFleetPredecessorRepositoryRoot(plan),
    toRoot: plan.desired.repositoryRoot,
    projectId: plan.desired.projectId,
  });
  if (comparison === "contained") return null;
  return comparison === "diverged"
    ? "node_root_move_store_diverged"
    : "node_root_move_store_unreadable";
}

/** Read-only: the move a plan needs, or why the plan cannot move this Node. */
export async function inspectNodeRepositoryRootMove(
  configPath: string,
  plan: NodeFleetOnboardingPlan,
  rule: NodeRootMoveStoreRule = "compare",
): Promise<NodeRepositoryRootMoveInspection> {
  const candidate = await moveCandidate(configPath, plan);
  if (candidate === null) return { kind: "blocked", reason: "node_repository_root_move_blocked" };
  const block = await storeBlock(plan, rule);
  return block === null
    ? { kind: "ready", stage: candidate.stage }
    : {
        kind: "blocked",
        reason: block,
        blockers: [{ code: block, message: STORE_BLOCK_MESSAGES[block] }],
      };
}

/**
 * Prepares an approved move: re-observes the configuration, backs its bytes up owner-only, and
 * writes the candidate to a private file. It never writes the configuration itself; only the
 * guarded service transition replaces it, after the running Node is frozen and stopped.
 */
export async function prepareNodeRepositoryRootMove(
  configPath: string,
  plan: NodeFleetOnboardingPlan,
  approved: NodeRepositoryRootMoveStage,
  rule: NodeRootMoveStoreRule = "compare",
): Promise<PreparedNodeRepositoryRootMove> {
  const candidate = await moveCandidate(configPath, plan);
  if (candidate === null || JSON.stringify(candidate.stage) !== JSON.stringify(approved))
    failNodeFleetApply(
      "node_repository_root_move_plan_stale",
      "The Node configuration changed after the checkout move was planned.",
    );
  // The stores are compared again before anything is written, since either root may have changed.
  const block = await storeBlock(plan, rule);
  if (block !== null) failNodeFleetApply(block, STORE_BLOCK_MESSAGES[block]);
  const backupPath = await backUpNodeConfig(
    configPath,
    candidate.original,
    NODE_CONFIG_ROOT_MOVE_BACKUP_INFIX,
  );
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-node-root-move-"));
  const configurationSource = resolve(directory, "node-config-candidate.json");
  try {
    await writeExclusiveFile(configurationSource, candidate.moved, 0o600);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    backupPath,
    configurationSource,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}
