// The observation handler in a repository's provider settings (ADR-0696 part 2): a `PreToolUse`,
// a `PostToolUse`, and a `PostToolUseFailure` group whose only handler runs Lervo's terminal hook
// with `--observe`, for the tools that run shell commands, so a session's own `gh` and `git push`
// calls are recorded from their start to their end, whether they succeed or fail.
import { parse, type ParseError } from "jsonc-parser";

import { mergeLervoHandlerGroup } from "./terminal-handler-group.js";
import type { TerminalIntegrationProvider } from "./terminal-integration-contract.js";
import { isObject } from "./terminal-integration-files.js";

/**
 * The tools each provider's hooks send for observation, matching the adapter's shell command
 * reading: the shell, and any tool whose name names GitHub. Codex has none yet; its sessions'
 * forge events are found by the forge poll.
 */
export const OBSERVATION_HOOK_TOOLS: Readonly<
  Partial<Record<TerminalIntegrationProvider, string>>
> = { claude: "Bash|.*[Gg]it[Hh]ub.*" };
/** The events the observation handler answers: a call's start, its end, and a failed end. */
export const OBSERVATION_HOOK_EVENTS = ["PreToolUse", "PostToolUse", "PostToolUseFailure"] as const;
/** Two bounded lookups at most; the handler never changes the call's outcome. */
export const OBSERVATION_HOOK_TIMEOUT_SECONDS = 15;

/** Whether `command` runs Lervo's terminal hook as the observation handler. */
export function isObservationCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--observe(?:\s|$)/u.test(command)
  );
}

/**
 * The settings `output` with Lervo's observation groups for `command`: one at `PreToolUse`, which
 * records a call's start, one at `PostToolUse`, which records its end, and one at
 * `PostToolUseFailure`, which closes the records of a call that failed.
 */
export function mergeObservationHandler(
  output: string,
  provider: TerminalIntegrationProvider,
  command: string,
): { content: string } | { blocker: "invalid_hook_shape" | "conflicting_lervo_hook" } {
  const matcher = OBSERVATION_HOOK_TOOLS[provider];
  if (matcher === undefined) return { content: output };
  let content = output;
  for (const event of OBSERVATION_HOOK_EVENTS) {
    const merged = mergeLervoHandlerGroup(content, {
      event,
      isLervoCommand: isObservationCommand,
      command,
      matcher,
      timeoutSeconds: OBSERVATION_HOOK_TIMEOUT_SECONDS,
    });
    if ("blocker" in merged) return merged;
    content = merged.content;
  }
  return { content };
}

/**
 * The events at which a session's settings files do not yet run the observation handler, so a
 * hosted session adds it only there and no event runs it twice. A handler is known by its command,
 * whatever its matcher: one written with an older matcher still runs for the shell, so adding a
 * second would run it twice, and the repository's integration replaces that matcher at its next
 * write (`mergeObservationHandler`).
 */
export function observationEventsMissing(
  settings: readonly string[],
): (typeof OBSERVATION_HOOK_EVENTS)[number][] {
  const runs = (event: (typeof OBSERVATION_HOOK_EVENTS)[number]) =>
    settings.some((text) => {
      const errors: ParseError[] = [];
      const root: unknown = parse(text, errors, { allowTrailingComma: true });
      if (errors.length > 0 || !isObject(root) || !isObject(root.hooks)) return false;
      const groups = root.hooks[event];
      return (
        Array.isArray(groups) &&
        groups.some(
          (group) =>
            isObject(group) &&
            Array.isArray(group.hooks) &&
            group.hooks.some((entry) => isObject(entry) && isObservationCommand(entry.command)),
        )
      );
    });
  return OBSERVATION_HOOK_EVENTS.filter((event) => !runs(event));
}
