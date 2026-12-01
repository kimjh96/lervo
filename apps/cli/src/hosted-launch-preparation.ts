// A new hosted session's launch in its worktree: the provider's launch for the intent, with the
// worktree's terminal hooks when the adapter declares hooks, and the environment that names the
// session (Lervo ADE sessions, "Hooks").
import type {
  HostedLaunch,
  HostedLaunchIntent,
  HostedSessionAdapter,
} from "@lervo/adapter-contract";

import { withSessionEnvironment, type SessionNames } from "./hosted-session-environment.js";
import type { HostedTerminalHookPlan } from "./hosted-terminal-hooks.js";

/** What preparing the launch reads: the adapter, and the worktree's terminal hooks if any. */
export interface HookedLaunchPorts {
  readonly adapter: HostedSessionAdapter;
  terminalHooks?(workspacePath: string): Promise<HostedTerminalHookPlan | undefined>;
}

/** The launch, and the terminal hooks it carries, which the launch record notes once written. */
export async function prepareHookedLaunch(
  intent: HostedLaunchIntent,
  ports: HookedLaunchPorts,
  workspacePath: string,
  names: SessionNames,
): Promise<{ terminal: HostedTerminalHookPlan | undefined; launch: HostedLaunch }> {
  const terminal =
    intent.hooks === undefined || ports.terminalHooks === undefined
      ? undefined
      : await ports.terminalHooks(workspacePath);
  const launch = withSessionEnvironment(
    ports.adapter.prepareLaunch(
      terminal === undefined || intent.hooks === undefined
        ? intent
        : { ...intent, hooks: { ...intent.hooks, terminal } },
    ),
    names,
  );
  return { terminal, launch };
}
