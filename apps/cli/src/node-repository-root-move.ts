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
import { compareRootMoveEventStores, type RootMoveStoreLineage } from "./node-root-move-stores.js";

/**
 * ADR-0672 part of the repository Node upgrade stage: the configuration bytes the running Node
 * read and the bytes that name the new checkout. Hashes only; the plan never carries paths.
 */
export interface NodeRepositoryRootMoveStage {
  sourceHash: string;
  movedHash: string;
  /** The new root's event store: none yet, or a history on the registered root's chain. */
  targetStore: "absent" | "compatible";
}

/** Why a planned move cannot run; each refusal changes nothing. */
export type NodeRepositoryRootMoveRefusal =
  | { reason: "node_repository_root_move_blocked" }
  | {
      reason: "node_root_move_store_diverged";
      stores: { source: RootMoveStoreLineage; target: RootMoveStoreLineage };
    }
  | { reason: "node_root_move_store_unverified" };

export type NodeRepositoryRootMoveInspection =
  | { status: "move"; stage: NodeRepositoryRootMoveStage }
  | ({ status: "refused" } & NodeRepositoryRootMoveRefusal);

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
async function configCandidate(
  configPath: string,
  plan: NodeFleetOnboardingPlan,
): Promise<{ original: string; moved: string } | null> {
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
  return { original, moved };
}

/**
 * The move a plan needs, read-only. ADR-0672: before any fence or configuration write, the new
 * root's event store must be absent, empty, or a prefix of the registered root's history; a store
 * with another genesis event or a head off that chain would run the Node on another history.
 */
async function moveCandidate(
  configPath: string,
  plan: NodeFleetOnboardingPlan,
): Promise<
  | { status: "move"; original: string; moved: string; stage: NodeRepositoryRootMoveStage }
  | ({ status: "refused" } & NodeRepositoryRootMoveRefusal)
> {
  const config = await configCandidate(configPath, plan);
  if (config === null) return { status: "refused", reason: "node_repository_root_move_blocked" };
  const stores = await compareRootMoveEventStores(
    nodeFleetPredecessorRepositoryRoot(plan),
    plan.desired.repositoryRoot,
  );
  if (stores.status === "unverified")
    return { status: "refused", reason: "node_root_move_store_unverified" };
  if (stores.status === "diverged")
    return {
      status: "refused",
      reason: "node_root_move_store_diverged",
      stores: { source: stores.source, target: stores.target },
    };
  return {
    status: "move",
    ...config,
    stage: {
      sourceHash: sha256(config.original),
      movedHash: sha256(config.moved),
      targetStore: stores.status,
    },
  };
}

export async function inspectNodeRepositoryRootMove(
  configPath: string,
  plan: NodeFleetOnboardingPlan,
): Promise<NodeRepositoryRootMoveInspection> {
  const candidate = await moveCandidate(configPath, plan);
  return candidate.status === "move" ? { status: "move", stage: candidate.stage } : candidate;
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
  // A store that diverged since planning is refused again here, still before any write.
  if (candidate.status === "refused" && candidate.reason !== "node_repository_root_move_blocked")
    failNodeFleetApply(
      candidate.reason,
      candidate.reason === "node_root_move_store_diverged"
        ? "The new checkout's event store holds another history than the registered checkout's."
        : "The new checkout's event store could not be compared with the registered checkout's.",
    );
  if (candidate.status !== "move" || JSON.stringify(candidate.stage) !== JSON.stringify(approved))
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
