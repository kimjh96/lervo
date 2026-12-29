// ADR-0728: the second Lervo `PreToolUse` group in a repository's provider settings. Its only
// handler runs Lervo's terminal hook with `--every-reply` for the tools the knowledge handler does
// not send, and prints only the owner rules placed in `every_reply`, so the answers to those tools
// end with them too. Every other group is the user's and stays.
import { mergeLervoHandlerGroup } from "./terminal-handler-group.js";
import type { TerminalIntegrationProvider } from "./terminal-integration-contract.js";

/**
 * The tools each provider's every-reply group answers, as its matcher takes them. A tool in
 * neither this list nor the knowledge handler's gets no ending. Codex runs no tool beyond its
 * knowledge handler's, so it has no such group.
 */
export const EVERY_REPLY_HOOK_TOOLS: Readonly<
  Partial<Record<TerminalIntegrationProvider, string>>
> = {
  claude: "Agent|Task|WebFetch|WebSearch|Skill|ToolSearch|TodoWrite|mcp__.*",
};
/**
 * The handler reads the built set and checks it against the store's later events, rebuilding it
 * when stale, within its own 1.5-second bound, so this bound is never reached.
 */
export const EVERY_REPLY_HOOK_TIMEOUT_SECONDS = 10;

/**
 * The event each provider runs once after the tool calls of one reply, where the every-reply
 * handler gives the titles for all of them (ADR-1075). Codex has no such event.
 */
const EVERY_REPLY_BATCH_EVENTS: Readonly<
  Partial<Record<TerminalIntegrationProvider, "PostToolBatch">>
> = { claude: "PostToolBatch" };

/**
 * The variable a pre-tool handler's command sets when the same settings run the batch handler too.
 * A variable and not an option: a CLI put back to an earlier release refuses an option it does not
 * know, and then gives a call none of its rules, while it ignores a variable. The context server gets
 * every `LERVO_HOOK_` variable of a hook.
 */
export const BATCH_HOOK_VARIABLE = "LERVO_HOOK_BATCH_END";

/**
 * The `command` of a pre-tool handler that ends its answers with the titles, told when the same
 * settings also run the batch handler. A checkout can go back to settings without one while a
 * session runs, so each handler learns it from its own command.
 */
export function preToolCommand(provider: TerminalIntegrationProvider, command: string): string {
  return EVERY_REPLY_BATCH_EVENTS[provider] === undefined
    ? command
    : `${BATCH_HOOK_VARIABLE}=1 ${command}`;
}

/** Whether `command` runs Lervo's terminal hook as the every-reply handler, through any launcher. */
export function isEveryReplyCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--every-reply(?:\s|$)/u.test(command)
  );
}

/**
 * The settings `output` with Lervo's one every-reply group for `command` before the other tools'
 * calls, and one after each batch of calls where the provider has that event. An earlier Lervo
 * group is replaced; a group that runs the handler beside a handler of the user's is a blocker.
 */
export function mergeEveryReplyHandler(
  output: string,
  provider: TerminalIntegrationProvider,
  command: string,
): { content: string } | { blocker: "invalid_hook_shape" | "conflicting_lervo_hook" } {
  const matcher = EVERY_REPLY_HOOK_TOOLS[provider];
  if (matcher === undefined) return { content: output };
  const handler = {
    isLervoCommand: isEveryReplyCommand,
    timeoutSeconds: EVERY_REPLY_HOOK_TIMEOUT_SECONDS,
  };
  const before = mergeLervoHandlerGroup(output, {
    ...handler,
    event: "PreToolUse",
    command: preToolCommand(provider, command),
    matcher,
  });
  const event = EVERY_REPLY_BATCH_EVENTS[provider];
  if ("blocker" in before || event === undefined) return before;
  return mergeLervoHandlerGroup(before.content, { ...handler, event, command });
}
