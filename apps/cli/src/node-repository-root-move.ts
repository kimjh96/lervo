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

/**
 * ADR-0669 part of the repository Node upgrade stage: the configuration bytes the running Node
 * read and the bytes that name the new checkout. Hashes only; the plan never carries paths.
 */
export interface NodeRepositoryRootMoveStage {
  sourceHash: string;
  movedHash: string;
}

/** An owner-only candidate the guarded service transition applies while the Node is stopped. */
export interface PreparedNodeRepositoryRootMove {
  backupPath: string;
  configurationSource: string;
  cleanup(): Promise<void>;
}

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

/** Read-only: the move a plan needs, or null when the configuration cannot be moved by it. */
export async function inspectNodeRepositoryRootMove(
  configPath: string,
  plan: NodeFleetOnboardingPlan,
): Promise<NodeRepositoryRootMoveStage | null> {
  return (await moveCandidate(configPath, plan))?.stage ?? null;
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
): Promise<PreparedNodeRepositoryRootMove> {
  const candidate = await moveCandidate(configPath, plan);
  if (candidate === null || JSON.stringify(candidate.stage) !== JSON.stringify(approved))
    failNodeFleetApply(
      "node_repository_root_move_plan_stale",
      "The Node configuration changed after the checkout move was planned.",
    );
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
