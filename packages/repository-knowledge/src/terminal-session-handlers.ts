// ADR-1099: the Lervo handlers a hosted session brings itself, because the settings files of its
// worktree predate them. A provider reads the settings of the folder a session works in, and those
// belong to the folder's branch: they hold the handlers of the release that last wrote them there.
// The full set is read from what this release's installer writes, so a handler added to the installer
// reaches such a session without a second list.
import {
  mergeTarget,
  selectedSources,
  SESSION_START_EVENT,
  SESSION_START_SOURCES,
  settingsHandlers,
  type SettingsHandler,
} from "./terminal-integration-provider.js";
import { runsTerminalHook, terminalHookCommand } from "./terminal-hook-commands.js";
import { parse } from "jsonc-parser";

import type { TerminalIntegrationProvider } from "./terminal-integration-contract.js";

/** The event a provider runs once after the tool calls of one reply (ADR-1075). */
export const BATCH_END_EVENT = "PostToolBatch";

/**
 * The variable a session's own handler sets to the worktree the session started in. The worktree's
 * settings can gain the same handler while the session runs, as a merge of the main branch does, and
 * the provider then runs both; the session's own one stands back. A variable, not an option, for the
 * reason `BATCH_HOOK_VARIABLE` names: an earlier CLI ignores it.
 */
export const SESSION_HANDLER_VARIABLE = "LERVO_HOOK_SESSION_WORKTREE";

/** One handler group the worktree's settings lack, as a session's settings file takes it. */
export interface AddedTerminalHandler {
  readonly event: string;
  readonly matcher?: string;
  /** What the handler does, as its command's last words say it, such as `--rule-part 5`. */
  readonly option: string;
  readonly command: string;
  readonly timeoutSeconds: number;
}

/** The option that says which of Lervo's handlers `command` runs; null for the base handler. */
function handlerOption(command: string): string | null {
  return (
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+(--[a-z-]+(?:\s+\d+)?)\s*$/u
      .exec(command)?.[1]
      ?.replace(/\s+/u, " ") ?? null
  );
}

/** The sources of `event` a matcher selects; an event without sources has one, itself. */
const sourcesOf = (event: string, matcher: unknown): readonly string[] =>
  event === SESSION_START_EVENT ? selectedSources(matcher) : [event];

/**
 * The sources of `event` for which `handlers` run the handler `option`, whatever its other matcher. A
 * handler counts when it runs `lervo terminal hook`, or the repository's launcher while `launcher`
 * says it is present, as for the base handler (`missingTerminalHookEvents`).
 */
function coveredSources(
  provider: TerminalIntegrationProvider,
  handlers: readonly SettingsHandler[],
  launcher: boolean,
  event: string,
  option: string,
): ReadonlySet<string> {
  const runs = (command: string) =>
    runsTerminalHook(command, provider, launcher) && handlerOption(command) === option;
  return new Set(
    handlers
      .filter((handler) => handler.event === event && handler.commands.some(runs))
      .flatMap((handler) => sourcesOf(event, handler.matcher)),
  );
}

/** Whether `settings` run the handler `option` at `event`, for `source` when the event has sources. */
export function terminalHandlerCovered(
  provider: TerminalIntegrationProvider,
  settings: readonly string[],
  launcher: boolean,
  handler: { readonly event: string; readonly option: string; readonly source?: string },
): boolean {
  const handlers = settings.flatMap(settingsHandlers);
  return coveredSources(provider, handlers, launcher, handler.event, handler.option).has(
    handler.source ?? handler.event,
  );
}

/** Every handler with an option this release's installer writes into an empty settings file. */
function installedHandlers(provider: TerminalIntegrationProvider): AddedTerminalHandler[] {
  const { hooks } = parse(mergeTarget(provider, null).content ?? "{}") as {
    hooks?: Record<
      string,
      { matcher?: string; hooks: { command: string; timeout: number }[] }[] | undefined
    >;
  };
  return Object.entries(hooks ?? {}).flatMap(([event, groups]) =>
    (groups ?? []).flatMap(({ matcher, hooks: entries }) =>
      entries.flatMap(({ command, timeout }) => {
        const option = handlerOption(command);
        return option === null
          ? []
          : [
              {
                event,
                ...(matcher === undefined ? {} : { matcher }),
                option,
                command,
                timeoutSeconds: timeout,
              },
            ];
      }),
    ),
  );
}

/**
 * The handlers beside the base one that this release installs and no file of `settings` runs, each
 * running `command` in place of the repository's launcher. A session start handler that covers only
 * some sources is added for the rest.
 */
export function missingTerminalHandlers(
  provider: TerminalIntegrationProvider,
  settings: readonly string[],
  launcher: boolean,
  command: string,
): AddedTerminalHandler[] {
  // Read once: read again for each handler, it took most of the time of the judgment whether a session
  // runs on outdated settings (pli_3a2a11e2).
  const running = settings.flatMap(settingsHandlers);
  return installedHandlers(provider).flatMap((handler) => {
    const covered = coveredSources(provider, running, launcher, handler.event, handler.option);
    const wanted = sourcesOf(handler.event, handler.matcher);
    const left = wanted.filter((source) => !covered.has(source));
    if (left.length === 0) return [];
    const { matcher: _whole, ...rest } = handler;
    const matcher =
      handler.event === SESSION_START_EVENT && left.length < SESSION_START_SOURCES.length
        ? left.join("|")
        : handler.matcher;
    return [
      {
        ...rest,
        ...(matcher === undefined ? {} : { matcher }),
        command: handler.command.replace(terminalHookCommand(provider), () => command),
      },
    ];
  });
}
