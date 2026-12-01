// Event resume (ADR-0696 part 2): the shell command a provider's tool call ran, as its
// `PostToolUse` hook gives it, so Lervo can read the forge events a session's own command made.

/** A provider's reading of the shell commands its tool calls run. */
export interface ShellCommandReading {
  /** The tools the post-tool hook sends, as the hook's matcher takes them, such as `Bash`. */
  readonly shellTools: string;
  /** The command a call of `toolName` ran, or null for a call that ran no shell command. */
  shellCommand(toolName: string, input: unknown): string | null;
  /**
   * Whether a call of `toolName` acts on the forge through input Lervo does not read, such as a
   * GitHub MCP tool: its session's comments may hide in it, so it records an execution window.
   */
  forgeTool(toolName: string): boolean;
}
