// ADR-1210: what a prompt tells its agent of a Lervo service that is off on this host.
import { homedir } from "node:os";

import { hostUpgradeLayout } from "./host-upgrade-layout.js";
import {
  stoppedServiceNotice,
  stoppedServiceStatePath,
  type StoppedServiceNotice,
} from "./stopped-service-notice.js";
import { stoppedServices } from "./stopped-services.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";

/**
 * The notice of this prompt, or null. A session of no agent is told nothing, because nobody would
 * have the service to start. One that cannot be made in time is left to the next prompt of any
 * agent: nothing was held for this one.
 */
export async function stoppedServiceAtPrompt(input: {
  readonly agentId: string | null;
  readonly environment: NodeJS.ProcessEnv;
  readonly occurredAt: string;
  readonly deadlineMs: number;
}): Promise<StoppedServiceNotice | null> {
  const { agentId, environment } = input;
  if (agentId === null) return null;
  const homeDirectory = environment.HOME ?? homedir();
  const { platform } = process;
  return withinTerminalDeadline(input.deadlineMs, "stopped_services", async () => {
    const stopped = await stoppedServices({
      ...{ homeDirectory, platform, environment },
      layout: hostUpgradeLayout({ homeDirectory, platform }),
    });
    return stopped === null
      ? null
      : stoppedServiceNotice({
          ...{ stopped, platform, now: new Date(input.occurredAt) },
          path: stoppedServiceStatePath(environment),
        });
  }).catch(() => null);
}
