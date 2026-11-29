import type { NodeRuntimeConfig } from "./config-types.js";
import type { NodeRuntimeHealthPublisher } from "./health.js";
import { openNodeSupervisionService } from "./supervision-startup.js";

/** Starts repository supervision when the Node configuration installs it. */
export async function openDeploymentSupervision(input: {
  config: NodeRuntimeConfig;
  health: NodeRuntimeHealthPublisher;
}) {
  const configuration = input.config.outcomeSupervision;
  if (configuration === undefined) return null;
  return openNodeSupervisionService({
    repositoryRoot: input.config.repositoryRoot,
    configuration,
    observeHealth: (health) => input.health.observeSupervision(health),
  });
}
