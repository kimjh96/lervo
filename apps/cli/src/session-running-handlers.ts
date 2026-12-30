// Which of Lervo's handlers a session runs, as the settings files say it now: those the provider merges
// for the worktree, and the session's own file, which holds what they lacked when it started
// (ADR-1099). A checkout whose settings an older release wrote holds fewer handlers than this
// release writes (ADR-1096), so a hook asks here instead of counting its own.
import type { HostedSessionAdapter } from "@lervo/adapter-contract";
import {
  installedRuleParts,
  rulePartOption,
  SESSION_HANDLER_VARIABLE,
  terminalHandlerCovered,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { hostedSessionSettingsText } from "./hosted-session-settings.js";
import { readSessionPromptEvidence } from "./session-prompt-evidence.js";
import { hostedTerminalHooks, worktreeHookSettings } from "./hosted-terminal-hooks.js";

/** A session start whose handlers are counted. */
export interface CountedStart {
  readonly provider: TerminalIntegrationProvider;
  readonly evidenceRoot: string;
  readonly executionRoot: string;
  readonly source: string;
  readonly providerSessionId: string;
}

/**
 * The settings file the session's process started from. A session that a clear started has no file of
 * its own name; the launch's evidence, which followed it, names the session the launch started.
 */
async function launchSettingsText(
  start: CountedStart,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const own = await hostedSessionSettingsText(start.providerSessionId, environment);
  if (own !== null) return own;
  const launched = (await readSessionPromptEvidence({ ...start, environment }))?.launchedSessionId;
  return launched === undefined ? null : hostedSessionSettingsText(launched, environment);
}

/** The part handlers that run at a session start; 0 when no settings file has one. */
export async function rulePartHandlersAt(
  start: CountedStart,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const { provider, executionRoot, source } = start;
  const [{ settings }, own] = await Promise.all([
    worktreeHookSettings(provider, executionRoot),
    launchSettingsText(start, environment),
  ]);
  return installedRuleParts(provider, own === null ? settings : [...settings, own], source);
}

/**
 * Whether a session in `worktree` that started from the settings file `started` lacks a handler this
 * release installs (ADR-1099): neither that file nor the worktree's settings run it. A new start adds
 * it, so a session just started lacks none.
 */
export async function lacksTerminalHandlers(
  adapter: HostedSessionAdapter,
  worktree: string,
  started: string,
): Promise<boolean> {
  return (await hostedTerminalHooks(adapter, worktree, { started })) !== undefined;
}

/** The hook that runs: its event, the source of a session start, and which handler answers it. */
export interface RunningHook {
  readonly provider: TerminalIntegrationProvider;
  readonly input: { readonly event: string; readonly source?: unknown };
  readonly handler: string | null;
  readonly rulePart: number | null;
}

/**
 * Whether the hook is a session's own handler (`SESSION_HANDLER_VARIABLE`) that the worktree's
 * settings have gained since the session started. The provider then runs both, and the worktree's
 * answers.
 */
export async function worktreeAnswersInstead(
  { provider, input, handler, rulePart }: RunningHook,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const worktree = environment[SESSION_HANDLER_VARIABLE];
  if (worktree === undefined || worktree === "") return false;
  const option = rulePart === null ? handler && `--${handler}` : rulePartOption(rulePart);
  if (option === null) return false;
  const { settings, launcher } = await worktreeHookSettings(provider, worktree, { environment });
  return terminalHandlerCovered(provider, settings, launcher, {
    event: input.event,
    option,
    ...(typeof input.source === "string" ? { source: input.source } : {}),
  });
}
