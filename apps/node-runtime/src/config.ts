import { parseSupervisionStartupConfiguration } from "./supervision-startup-config.js";
import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";

import { readOwnerOnlyText, RuntimeSecurityError } from "@lervo/runtime-security";

import type { NodeRuntimeConfig } from "./config-types.js";
import {
  configRecord,
  configText,
  exactConfigKeys,
  optionalConfigInteger,
} from "./config-values.js";
import { NodeRuntimeError } from "./errors.js";
import * as removed from "./discord-config-removal.js";
import * as retired from "./hub-config-removal.js";

const MAX_CONFIG_BYTES = 1_048_576;

/**
 * ADR-0673 and ADR-0694: fields of removed surfaces are ignored, whatever they
 * hold, so the exact-key check below never sees them.
 */
export function parseNodeRuntimeConfig(value: unknown, baseDirectory: string): NodeRuntimeConfig {
  const source = retired.omitRetiredHubConfigFields(
    removed.omitRemovedConfigFields(configRecord(value, "Node runtime config")),
  );
  exactConfigKeys(
    source,
    ["outcomeSupervision", "schemaVersion", "repositoryRoot", "repositoryReplica"],
    "Node runtime config",
  );
  if (source.schemaVersion !== 1) {
    throw new NodeRuntimeError("invalid_config", "Node runtime config schemaVersion must be 1.");
  }
  const outcomeSupervision =
    source.outcomeSupervision === undefined
      ? undefined
      : parseSupervisionStartupConfiguration(source.outcomeSupervision);
  const repositoryReplica =
    source.repositoryReplica === undefined
      ? undefined
      : configRecord(source.repositoryReplica, "repositoryReplica");
  if (repositoryReplica !== undefined) {
    exactConfigKeys(
      repositoryReplica,
      ["required", "maximumStalenessMs", "waitTimeoutMs", "pollIntervalMs"],
      "repositoryReplica",
    );
    if (repositoryReplica.required !== true) {
      throw new NodeRuntimeError(
        "invalid_config",
        "repositoryReplica.required must be true when replica readiness is configured.",
      );
    }
  }
  const replicaInteger = (key: string, minimum: number, maximum: number) =>
    repositoryReplica === undefined
      ? undefined
      : optionalConfigInteger(repositoryReplica, key, minimum, maximum, "repositoryReplica");
  const maximumStalenessMs = replicaInteger("maximumStalenessMs", 1_000, 300_000);
  const replicaWaitTimeoutMs = replicaInteger("waitTimeoutMs", 1_000, 300_000);
  const replicaPollIntervalMs = replicaInteger("pollIntervalMs", 100, 10_000);
  if (
    repositoryReplica !== undefined &&
    (maximumStalenessMs === undefined ||
      replicaWaitTimeoutMs === undefined ||
      replicaPollIntervalMs === undefined)
  ) {
    throw new NodeRuntimeError(
      "invalid_config",
      "repositoryReplica requires every bounded readiness interval.",
    );
  }
  return {
    schemaVersion: 1,
    ...(outcomeSupervision === undefined ? {} : { outcomeSupervision }),
    repositoryRoot: resolve(baseDirectory, configText(source.repositoryRoot, "repositoryRoot")),
    ...(repositoryReplica === undefined
      ? {}
      : {
          repositoryReplica: {
            required: true as const,
            maximumStalenessMs: maximumStalenessMs!,
            waitTimeoutMs: replicaWaitTimeoutMs!,
            pollIntervalMs: replicaPollIntervalMs!,
          },
        }),
  };
}

export async function loadNodeRuntimeConfigSnapshot(path: string): Promise<{
  config: NodeRuntimeConfig;
  sourceDigest: string;
  /** ADR-0673, ADR-0694: removed fields the file still sets; the parsed configuration ignores them. */
  ignoredFields: string[];
  /** One startup-diagnostic line per removed surface that `ignoredFields` names. */
  warnings: string[];
}> {
  const absolutePath = resolve(path);
  let serialized: string;
  try {
    serialized = await readOwnerOnlyText(absolutePath, MAX_CONFIG_BYTES);
  } catch (error) {
    const code =
      error instanceof RuntimeSecurityError && error.code === "invalid_text"
        ? "invalid_config"
        : "unsafe_runtime_file";
    throw new NodeRuntimeError(code, "Could not read the Node runtime config file safely.", {
      cause: error,
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch (error) {
    throw new NodeRuntimeError("invalid_config", "The Node runtime config is not valid JSON.", {
      cause: error,
    });
  }
  const surface = removed.ignoredConfigFields(value);
  const hub = retired.ignoredHubConfigFields(value);
  return {
    config: parseNodeRuntimeConfig(value, dirname(absolutePath)),
    ignoredFields: [...surface.ignoredFields, ...hub.ignoredFields],
    warnings: [...surface.warnings, ...hub.warnings],
    sourceDigest: `sha256:${createHash("sha256").update(serialized).digest("hex")}`,
  };
}

export async function loadNodeRuntimeConfig(path: string): Promise<NodeRuntimeConfig> {
  return (await loadNodeRuntimeConfigSnapshot(path)).config;
}
