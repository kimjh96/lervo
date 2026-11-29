import { realpath } from "node:fs/promises";

import { loadProjectManifest } from "@lervo/project";
import { defaultNodeFleetRegistryPath } from "@lervo/repository-registry";

import { failNodeFleetApply, inspectNodeFleetStatus } from "./node-fleet-apply.js";
import type { DescribeInstalledNodeLauncher } from "./node-fleet-runtime-material.js";
import type { NodeHistoryMoveSubject } from "./node-history-move-plan.js";
import { inspectRegisteredNodeUpgrade, waitsOnlyForHub } from "./upgrade-node.js";
import { readCliPackageVersion } from "./version-command.js";

/**
 * The installed Node this checkout's project registers elsewhere, inspected as `lervo upgrade`
 * would, except that the ADR-0676 store comparison is replaced by the carry (ADR-0679).
 */
export async function inspectNodeHistoryMoveSubject(
  root: string,
  describeLauncher?: DescribeInstalledNodeLauncher,
): Promise<NodeHistoryMoveSubject> {
  const physicalRoot = await realpath(root);
  const { projectId } = await loadProjectManifest(physicalRoot);
  const inspection = await inspectRegisteredNodeUpgrade(
    physicalRoot,
    projectId,
    readCliPackageVersion(),
    describeLauncher,
    "carried",
  );
  if (inspection.plan === null || inspection.configPath === null)
    failNodeFleetApply(
      "node_history_move_node_unavailable",
      `No installed Node of this project can move here (${inspection.stage.reason}).`,
    );
  const fleet = await inspectNodeFleetStatus({ registryPath: defaultNodeFleetRegistryPath() });
  const status = fleet.instances.find((instance) => instance.projectId === projectId);
  return {
    plan: inspection.plan,
    configPath: inspection.configPath,
    stage: inspection.stage,
    ...(inspection.pathDirectories === undefined
      ? {}
      : { pathDirectories: inspection.pathDirectories }),
    nodeReady:
      status !== undefined && (status.recoveryAction === "none" || waitsOnlyForHub(status)),
  };
}
