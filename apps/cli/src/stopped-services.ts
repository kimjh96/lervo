// ADR-1210: which of the services that Lervo keeps running on this host is installed and does not run.
// It reads files and looks at processes. It asks no service manager, so a prompt can afford it.
import { access } from "node:fs/promises";

import {
  hostKnowledgeResidentStatusPath,
  readHostKnowledgeResidentStatus,
} from "@lervo/repository-knowledge-runtime";

// @ts-expect-error The repository service script intentionally remains plain ESM.
import { runtimeServiceTargetPath } from "../../../scripts/distribution/render-runtime-service.mjs";

import { holdsHostProcessLock } from "./host-process-lock.js";
import type { HostUpgradeLayout } from "./host-upgrade-layout.js";

/** The services of a host, by the runtime name their definitions are rendered with. */
export const KEPT_SERVICES = ["knowledge-host", "host-follow"] as const;
export type KeptService = (typeof KEPT_SERVICES)[number];

export interface KeptServiceHost {
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly layout: HostUpgradeLayout;
  readonly environment: NodeJS.ProcessEnv;
}

async function isInstalled(service: KeptService, host: KeptServiceHost): Promise<boolean> {
  const manager = host.platform === "darwin" ? "launchd" : "systemd";
  const target = runtimeServiceTargetPath(
    { manager, runtime: service, instance: null },
    host.homeDirectory,
  ) as string;
  return access(target).then(
    () => true,
    () => false,
  );
}

/** Whether its process runs; null when what it wrote of itself does not read. */
async function runs(service: KeptService, host: KeptServiceHost): Promise<boolean | null> {
  if (service === "host-follow") return holdsHostProcessLock(host.layout.follow.lockPath);
  const path = hostKnowledgeResidentStatusPath(host.environment);
  if (path === null) return null;
  const { status } = await readHostKnowledgeResidentStatus(path);
  return status === "invalid" ? null : status === "running";
}

/**
 * The installed services whose process does not run. Null when that cannot be said now: an upgrade
 * of this host stops and starts them itself.
 */
export async function stoppedServices(host: KeptServiceHost): Promise<KeptService[] | null> {
  if (await holdsHostProcessLock(host.layout.lockPath)) return null;
  const looked = await Promise.all(
    KEPT_SERVICES.map(async (service) =>
      (await isInstalled(service, host)) && (await runs(service, host)) === false ? [service] : [],
    ),
  );
  return looked.flat();
}
