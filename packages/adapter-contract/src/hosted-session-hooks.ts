// Lervo's hooks for a hosted session (ADR-0613, ADR-0632): the session-scoped settings file with
// the recording handler, and the terminal hooks for events a worktree's own settings lack.

import { isAbsolute } from "node:path";

/** The longest hook command an intent may carry. */
export const MAX_HOOK_COMMAND_CHARACTERS = 1024;

/** How a provider names a hook event, such as `PostToolBatch`. */
const HOOK_EVENT_NAME = /^[A-Z][A-Za-z]{0,63}$/u;

/** The provider events a hosted session's terminal hooks may answer. */
export const HOSTED_TERMINAL_HOOK_EVENTS = [
  "SessionStart",
  "PreCompact",
  "UserPromptSubmit",
  "Stop",
  "PreToolUse",
] as const;

/** One provider event the terminal hooks answer, such as `UserPromptSubmit`. */
export interface HostedTerminalHookEvent {
  readonly name: (typeof HOSTED_TERMINAL_HOOK_EVENTS)[number];
  /**
   * Limits a `SessionStart` handler to the sources the worktree's own hooks leave out, such as
   * `resume|compact`, so no source runs Lervo twice; absent, the handler answers every source. A
   * `PreToolUse` handler must name the tools whose writes Lervo claims, such as `Edit|Write`.
   */
  readonly matcher?: string;
}

/** The terminal hook command and the provider events it answers. */
export interface HostedTerminalHooks {
  readonly command: string;
  readonly events: readonly HostedTerminalHookEvent[];
  /**
   * The command that answers `PreToolUse`, required with that event: the terminal command marked
   * as the claim handler, so a launcher that no server answers can defer it without reading it.
   */
  readonly claimCommand?: string;
  /**
   * ADR-1099: Lervo's other handlers that no settings file the session merges runs, such as the rule
   * parts of a session start or the end of a batch of calls. An adapter that writes terminal hooks
   * writes every one, each in a group of its own.
   */
  readonly handlers?: readonly HostedHookHandler[];
  /**
   * What the session's process environment says of the written handlers. An adapter that writes them
   * adds it to the launch's environment.
   */
  readonly environment?: Readonly<Record<string, string>>;
}

/** One handler of a provider event, with the tools or the session sources it answers. */
export interface HostedHookHandler {
  readonly event: string;
  readonly matcher?: string;
  readonly command: string;
  readonly timeoutSeconds: number;
}

/**
 * Lervo's hook handler for a hosted session. Lervo passes it only to an adapter that declares
 * `hooks`, and writes the adapter's settings file before the launch returns.
 */
export interface HostedSessionHooks {
  /** Where Lervo writes the session-scoped settings file: an absolute path. */
  readonly settingsPath: string;
  /** The command line the provider runs at each session event, such as the session's start. */
  readonly command: string;
  /**
   * Lervo's terminal hooks for the provider events the worktree's settings lack, so every hosted
   * session is a Lervo session (ADR-0632). Events Lervo already hooks are left out, so no event
   * runs Lervo twice. An adapter that writes them writes a handler for every listed event.
   */
  readonly terminal?: HostedTerminalHooks;
}

/** Why a hook part of a launch intent is invalid, or null when it is valid. */
export function hostedSessionHooksProblem(hooks: HostedSessionHooks): string | null {
  if (!isAbsolute(hooks.settingsPath)) return "The settings file must be an absolute path.";
  if (!validCommand(hooks.command))
    return "The hook command must be one line of 1 to 1,024 characters.";
  const terminal = hooks.terminal;
  if (terminal === undefined) return null;
  if (!validCommand(terminal.command))
    return "The terminal hook command must be one line of 1 to 1,024 characters.";
  const handlers = terminal.handlers ?? [];
  for (const handler of handlers) {
    if (!validCommand(handler.command))
      return "A hook handler's command must be one line of 1 to 1,024 characters.";
    if (!HOOK_EVENT_NAME.test(handler.event)) return "A hook handler names one event.";
    if (handler.matcher !== undefined && !toolMatcher(handler.matcher))
      return "A hook handler takes a matcher of one to eight names.";
    if (!Number.isInteger(handler.timeoutSeconds) || handler.timeoutSeconds < 1)
      return "A hook handler takes a timeout in whole seconds.";
  }
  const names = terminal.events.map((event) => event.name);
  if (
    (names.length === 0 && handlers.length === 0) ||
    new Set(names).size !== names.length ||
    !names.every((name) => (HOSTED_TERMINAL_HOOK_EVENTS as readonly string[]).includes(name))
  )
    return "Terminal hooks need an event or a handler, and known, unique events.";
  if (
    names.includes("PreToolUse") &&
    (terminal.claimCommand === undefined || !validCommand(terminal.claimCommand))
  )
    return "A PreToolUse terminal hook needs a claim command of 1 to 1,024 characters.";
  for (const event of terminal.events) {
    if (event.name === "PreToolUse") {
      if (event.matcher === undefined || !toolMatcher(event.matcher))
        return "A PreToolUse terminal hook takes a matcher of one to eight tool names.";
    } else if (
      event.matcher !== undefined &&
      (event.name !== "SessionStart" || !/^[a-z]+(?:\|[a-z]+){0,7}$/u.test(event.matcher))
    )
      return "Only a SessionStart terminal hook takes a matcher of session sources.";
  }
  return null;
}

/** A tool name, or a pattern over tool names such as `.*[Gg]it[Hh]ub.*`: one to eight of them. */
function toolMatcher(matcher: string): boolean {
  return /^[A-Za-z.*[\]][\w.*[\]-]*(?:\|[A-Za-z.*[\]][\w.*[\]-]*){0,7}$/u.test(matcher);
}

function validCommand(command: string): boolean {
  return (
    command.trim().length > 0 &&
    command.length <= MAX_HOOK_COMMAND_CHARACTERS &&
    !/[\r\n]/u.test(command)
  );
}
