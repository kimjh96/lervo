import { createHash } from "node:crypto";

import type { NodeFleetOnboardingPlan } from "@lervo/repository-registry";

import type {
  NodeConfigExecutablesInspection,
  NodeConfigExecutablesStage,
} from "./node-config-executable-upgrade.js";
import type {
  NodeRepositoryRootMoveInspection,
  NodeRepositoryRootMoveStage,
} from "./node-repository-root-move.js";
import type { RootMoveStoreLineage } from "./node-root-move-stores.js";

export interface NodeUpgradeStage {
  disposition: "current" | "safe_apply" | "lervo_debt" | "blocked";
  registered: boolean;
  planId: string | null;
  runtimeVersion: { current: string | null; desired: string };
  runtimeBuildHash: string | null;
  configPathDigest: string | null;
  serviceTargetHash: string | null;
  /** ADR-0470: hash of the definition this upgrade renders, including tool directories. */
  desiredServiceHash?: string | null;
  /** ADR-0488: the host CLI pointer and the configuration's version-specific paths. */
  configExecutables?: NodeConfigExecutablesStage;
  /** ADR-0672: the configuration hashes of a move to another checkout of the same project. */
  repositoryRootMove?: NodeRepositoryRootMoveStage;
  /** ADR-0672: both checkouts' event histories when a move is refused for diverging. */
  repositoryRootMoveStores?: { source: RootMoveStoreLineage; target: RootMoveStoreLineage };
  reason: string;
  blockers?: Array<{ code: string; message: string }>;
}

export interface NodeUpgradeInspection {
  stage: NodeUpgradeStage;
  plan: NodeFleetOnboardingPlan | null;
  configPath: string | null;
  /** The resolved service PATH tool directories the apply renders. */
  pathDirectories?: string[];
  configExecutables?: NodeConfigExecutablesInspection;
  /** False when only the CLI pointer or configuration changes and the deployment is current. */
  replaceDeployment?: boolean;
  /**
   * ADR-0561: a legacy singleton is transitioned inside the same guarded apply. Its definition is
   * archived as the backup after the repository Node verifies ready.
   */
  transitionLegacy?: boolean;
}

export function sha256(value: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

/** One Node stage observation; the configuration path is reported only as its digest. */
export function stage(input: {
  disposition: NodeUpgradeStage["disposition"];
  registered: boolean;
  planId: string | null;
  currentVersion: string | null;
  desiredVersion: string;
  runtimeBuildHash?: string | null;
  configPath?: string | null;
  serviceTargetHash?: string | null;
  reason: string;
}): NodeUpgradeStage {
  return {
    disposition: input.disposition,
    registered: input.registered,
    planId: input.planId,
    runtimeVersion: { current: input.currentVersion, desired: input.desiredVersion },
    runtimeBuildHash: input.runtimeBuildHash ?? null,
    configPathDigest:
      input.configPath === undefined || input.configPath === null ? null : sha256(input.configPath),
    serviceTargetHash: input.serviceTargetHash ?? null,
    reason: input.reason,
  };
}

const storeLine = (store: RootMoveStoreLineage): string =>
  `genesis ${store.genesisEventId ?? "none"}, ${store.eventCount} ${store.eventCount === 1 ? "event" : "events"}`;

/**
 * ADR-0672: a move applies only when the configuration still names the root it leaves and the new
 * root's event store is absent or on that root's chain. A configuration it cannot move blocks the
 * stage; a store refusal is Lervo's own debt, so only this repository waits and the host upgrade
 * goes on.
 */
export function repositoryRootMoveStage(
  fields: Omit<Parameters<typeof stage>[0], "disposition" | "reason">,
  move: NodeRepositoryRootMoveInspection,
): NodeUpgradeStage {
  if (move.status === "move")
    return {
      ...stage({ ...fields, disposition: "safe_apply", reason: "node_repository_root_moved" }),
      repositoryRootMove: move.stage,
    };
  if (move.reason === "node_repository_root_move_blocked")
    return stage({ ...fields, disposition: "blocked", reason: move.reason });
  const refused = stage({ ...fields, disposition: "lervo_debt", reason: move.reason });
  if (move.reason === "node_root_move_store_unverified")
    return {
      ...refused,
      blockers: [
        {
          code: move.reason,
          message:
            "An event store exists in the checkout the Node would move to, but it could not be compared with the registered checkout's. The Node stays where it is.",
        },
      ],
    };
  return {
    ...refused,
    repositoryRootMoveStores: move.stores,
    blockers: [
      {
        code: move.reason,
        message: `The checkout the Node would move to holds another event history for this project (registered checkout: ${storeLine(move.stores.source)}; new checkout: ${storeLine(move.stores.target)}). The Node stays at the registered checkout until one history is chosen.`,
      },
    ],
  };
}
