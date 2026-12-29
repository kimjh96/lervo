// Which of Lervo's handlers a session runs, as the settings files say it now: those the provider merges
// for the worktree, and the session's own file, which holds what they lacked when it started
// (ADR-1099). A checkout whose settings an older release wrote holds fewer handlers than this
// release writes (ADR-1096), so a hook asks here instead of counting its own.
import {
  installedRuleParts,
  rulePartOption,
  SESSION_HANDLER_VARIABLE,
  terminalHandlerCovered,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { hostedSessionSettingsText } from "./hosted-session-settings.js";
import { worktreeHookSettings } from "./hosted-terminal-hooks.js";

/** The part handlers that run at a session start from `source`; 0 when no settings file has one. */
export async function rulePartHandlersAt(
  provider: TerminalIntegrationProvider,
  executionRoot: string,
  source: string,
  providerSessionId: string,
): Promise<number> {
  const [{ settings }, own] = await Promise.all([
    worktreeHookSettings(provider, executionRoot),
    hostedSessionSettingsText(providerSessionId),
  ]);
  return installedRuleParts(provider, own === null ? settings : [...settings, own], source);
}

/** The hook that runs: its event, the source of a session start, and which handler answers it. */
export interface RunningHandler {
  readonly event: string;
  readonly source?: string;
  readonly handler: string | null;
  readonly rulePart: number | null;
}

/**
 * Whether the hook is a session's own handler (`SESSION_HANDLER_VARIABLE`) that the worktree's
 * settings have gained since the session started. The provider then runs both, and the worktree's
 * answers.
 */
export async function worktreeAnswersInstead(
  provider: TerminalIntegrationProvider,
  running: RunningHandler,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const worktree = environment[SESSION_HANDLER_VARIABLE];
  if (worktree === undefined || worktree === "") return false;
  const option =
    running.rulePart === null
      ? running.handler === null
        ? null
        : `--${running.handler}`
      : rulePartOption(running.rulePart);
  if (option === null) return false;
  const { settings, launcher } = await worktreeHookSettings(provider, worktree, { environment });
  return terminalHandlerCovered(provider, settings, launcher, {
    event: running.event,
    option,
    ...(running.source === undefined ? {} : { source: running.source }),
  });
}
