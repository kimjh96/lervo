import { readFile, realpath, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { loadNodeRuntimeConfig } from "@lervo/node-runtime";
import {
  nodeFleetPredecessorRepositoryRoot,
  type NodeFleetOnboardingPlan,
} from "@lervo/repository-registry";

import { failNodeFleetApply as fail } from "./node-fleet-apply-contract.js";

function safeAbsolute(value: string): boolean {
  return resolve(value) === value && !/[\0\r\n]/u.test(value);
}

/** Fails unless one Node runtime configuration names the given root, destination, and Node. */
async function assertConfigNames(
  path: string,
  root: string,
  plan: NodeFleetOnboardingPlan,
): Promise<void> {
  const config = await loadNodeRuntimeConfig(path).catch((error: unknown) =>
    fail("node_fleet_config_invalid", "The Node runtime config could not be verified.", error),
  );
  const configRoot = await realpath(config.repositoryRoot).catch((error: unknown) =>
    fail(
      "node_fleet_config_invalid",
      "The configured repository root could not be verified.",
      error,
    ),
  );
  if (
    configRoot !== root ||
    config.hub.destinationId !== plan.desired.destinationId ||
    (config.remoteCommands !== undefined && config.remoteCommands.nodeId !== plan.desired.nodeId)
  )
    fail(
      "node_fleet_config_mismatch",
      "The runtime config does not match the planned repository, destination, or Node identity.",
    );
}

/**
 * The verified configuration path for one plan. ADR-0672: on a checkout move the installed
 * configuration still names the registered root the running Node works in, and the replacement
 * the guarded transition applies must name the new root; a move without one is refused.
 */
export async function verifyNodeFleetConfigBinding(input: {
  plan: NodeFleetOnboardingPlan;
  configPath: string;
  configurationSource?: string;
}): Promise<string> {
  const configPath = resolve(input.configPath);
  if (!safeAbsolute(configPath))
    fail("node_fleet_config_invalid", "The Node runtime config path must be absolute and safe.");
  await assertConfigNames(configPath, nodeFleetPredecessorRepositoryRoot(input.plan), input.plan);
  if (input.plan.registry.reconciliation === "move") {
    if (input.configurationSource === undefined)
      fail(
        "node_fleet_move_config_required",
        "Moving a Node to another checkout requires `lervo upgrade`, which prepares its configuration.",
      );
    await assertConfigNames(
      resolve(input.configurationSource),
      input.plan.desired.repositoryRoot,
      input.plan,
    );
  }
  return configPath;
}

/**
 * ADR-0672: keeps the configuration bytes a move replaces as a private file in the apply's own
 * directory, so compensation can carry them back through the guarded rollback transition.
 */
export async function retainMovedNodeConfig(
  plan: NodeFleetOnboardingPlan,
  configPath: string,
  directory: string,
): Promise<string | undefined> {
  if (plan.registry.reconciliation !== "move") return undefined;
  const retained = resolve(directory, "previous-configuration.json");
  await writeFile(retained, await readFile(configPath), { mode: 0o600, flag: "wx" });
  return retained;
}
