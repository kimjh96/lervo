// How Claude Code's `PreToolUse` hook runs another shell command in place of a `Bash` call's own
// (ADR-0717). Claude Code runs `hookSpecificOutput.updatedInput` and checks it against the owner's
// permission rules when the answer carries no permission decision, so the answer never carries one.
import type { ShellCommandRewrite } from "@lervo/adapter-contract";

/** Claude Code's `Bash` timeout when a call names none. */
export const CLAUDE_BASH_DEFAULT_TIMEOUT_MS = 120_000;
/** The longest `Bash` timeout Claude Code accepts. */
const CLAUDE_BASH_MAXIMUM_TIMEOUT_MS = 600_000;

function bashTimeoutMs(fields: Record<string, unknown>): number | null {
  if (fields.run_in_background === true) return null;
  const timeout = fields.timeout;
  return typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
    ? Math.min(timeout, CLAUDE_BASH_MAXIMUM_TIMEOUT_MS)
    : CLAUDE_BASH_DEFAULT_TIMEOUT_MS;
}

export const claudeShellRewrite: ShellCommandRewrite = {
  shellCall: (toolName, input) => {
    if (toolName !== "Bash") return null;
    const fields = (input ?? {}) as Record<string, unknown>;
    return typeof fields.command === "string" && fields.command !== ""
      ? { command: fields.command, timeoutMs: bashTimeoutMs(fields) }
      : null;
  },
  // `updatedInput` replaces the whole input, so every other field the call gave stays as it was.
  rewriteAnswer: (input, command, context) =>
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...((input ?? {}) as Record<string, unknown>), command },
        ...(context === null ? {} : { additionalContext: context }),
      },
    })}\n`,
};
