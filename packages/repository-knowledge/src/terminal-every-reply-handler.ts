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

/** Whether `command` runs Lervo's terminal hook as the every-reply handler, through any launcher. */
export function isEveryReplyCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--every-reply(?:\s|$)/u.test(command)
  );
}

/**
 * The settings `output` with Lervo's one every-reply group for `command`. An earlier Lervo group
 * is replaced; a group that runs the handler beside a handler of the user's is a blocker.
 */
export function mergeEveryReplyHandler(
  output: string,
  provider: TerminalIntegrationProvider,
  command: string,
): { content: string } | { blocker: "invalid_hook_shape" | "conflicting_lervo_hook" } {
  const matcher = EVERY_REPLY_HOOK_TOOLS[provider];
  if (matcher === undefined) return { content: output };
  return mergeLervoHandlerGroup(output, {
    event: "PreToolUse",
    isLervoCommand: isEveryReplyCommand,
    command,
    matcher,
    timeoutSeconds: EVERY_REPLY_HOOK_TIMEOUT_SECONDS,
  });
}
