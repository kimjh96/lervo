import { realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, resolve } from "node:path";

import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import {
  applyHostResidentService,
  defaultKnowledgeHostServicePorts,
  inspectHostResidentService,
  type KnowledgeHostServicePorts,
} from "./knowledge-host-service.js";

/** The state a scratch home, a test, or a second Lervo state reports instead of a service. */
const NOT_ACCOUNT_STATE = "host_service_not_account_state";

const truePath = (path: string) => realpath(path).catch(() => resolve(path));

/**
 * launchd and systemd keep one service domain per account, whatever `HOME` says. So onboarding
 * installs the service only for the account's own home and Lervo state directory.
 */
async function servesAccountState(
  ports: KnowledgeHostServicePorts,
  accountHome: string,
): Promise<boolean> {
  if ((await truePath(ports.homeDirectory)) !== (await truePath(accountHome))) return false;
  const { LERVO_USER_STATE_DIRECTORY: override, ...environment } = ports.environment;
  return (
    override === undefined ||
    (await truePath(override)) ===
      (await truePath(dirname(defaultRepositoryRegistryPath(environment))))
  );
}

export interface HostServiceOnboarding {
  /** What this host's knowledge service is now, or why onboarding left it alone. */
  code: string;
  installed: boolean;
}

/**
 * ADR-0939: installs the ADR-0470 host resident service where it is missing, so a first project's
 * upkeep needs no `lervo upgrade`. A stopped, outdated, or conflicting service is only reported:
 * `lervo upgrade --apply` owns those, and another CLI build's `lervo init` must not replace it.
 */
export async function onboardHostResidentService(
  ports: KnowledgeHostServicePorts = defaultKnowledgeHostServicePorts(),
  accountHome: string = userInfo().homedir,
): Promise<HostServiceOnboarding> {
  if (!(await servesAccountState(ports, accountHome)))
    return { code: NOT_ACCOUNT_STATE, installed: false };
  const stage = await inspectHostResidentService(ports);
  if (stage.action !== "install") return { code: stage.reason, installed: false };
  await applyHostResidentService(stage, ports);
  return { code: "host_service_installed", installed: true };
}
