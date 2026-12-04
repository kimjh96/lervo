// How Claude Code's `PreToolUse` hook runs another shell command in place of a `Bash` call's own
// (ADR-0717). Claude Code runs `hookSpecificOutput.updatedInput` and checks it against the owner's
// permission rules when the answer carries no permission decision, so the answer never carries one.
// In the `default` and `acceptEdits` modes Claude Code 2.1.330 refused the replaced shape, a group in
// braces, as a command it cannot check before it runs; `plan` runs no command. Only
// `bypassPermissions` and `auto` were seen running it.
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

/** The permission modes in which Claude Code was seen running the replaced command. */
const REWRITABLE_MODES = new Set(["bypassPermissions", "auto"]);

export const claudeShellRewrite: ShellCommandRewrite = {
  permissionRefusal: (mode) =>
    mode !== null && REWRITABLE_MODES.has(mode)
      ? null
      : `Claude Code refuses the replaced command in permission mode ${mode ?? "unknown"}`,
  shellCall: (toolName, input) => {
    if (toolName !== "Bash") return null;
    const fields = (input ?? {}) as Record<string, unknown>;
    return typeof fields.command === "string" && fields.command !== ""
      ? { command: fields.command, timeoutMs: bashTimeoutMs(fields) }
      : null;
  },
  // `updatedInput` replaces the whole input, so every other field the call gave stays as it was.
  // A call in the background has no timeout to grow.
  rewriteAnswer: (input, command, context, waitMs) => {
    const fields = (input ?? {}) as Record<string, unknown>;
    const timeout = bashTimeoutMs(fields);
    return `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: {
          ...fields,
          command,
          ...(timeout === null
            ? {}
            : { timeout: Math.min(CLAUDE_BASH_MAXIMUM_TIMEOUT_MS, timeout + waitMs) }),
        },
        ...(context === null ? {} : { additionalContext: context }),
      },
    })}\n`;
  },
};
