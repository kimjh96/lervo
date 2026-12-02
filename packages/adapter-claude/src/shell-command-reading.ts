// The shell commands of Claude Code's tool calls, for event resume (ADR-0696 part 2). The package
// exports this module alone as `./shell-commands`, so the terminal hook runtime reads a `Bash`
// call's command without loading the adapter.
import type { ShellCommandReading } from "@lervo/adapter-contract";

/** Claude Code runs shell commands through `Bash`, whose input names the command. */
export const claudeShellCommands: ShellCommandReading = {
  // Any tool whose name names GitHub, such as `mcp__github__add_issue_comment`, is observed too.
  shellTools: "Bash|.*[Gg]it[Hh]ub.*",
  shellCommand(toolName, input) {
    if (toolName !== "Bash") return null;
    const command = (input ?? {}) as { command?: unknown };
    return typeof command.command === "string" && command.command !== "" ? command.command : null;
  },
  forgeTool: (toolName) => toolName !== "Bash" && /github/iu.test(toolName),
};
