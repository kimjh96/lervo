import type { NodeRuntimeConfig } from "./config-types.js";
import { loadNodeBearerToken } from "./credentials.js";

export async function preflightNodeRuntimeCredentials(config: NodeRuntimeConfig): Promise<void> {
  await loadNodeBearerToken(config.hub.bearerTokenFile);
}
