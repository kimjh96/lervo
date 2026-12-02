// What one tool call of a hosted turn acted on, whole, for the core within the resident process
// (Lervo ADE rooms, "Bounds"). The provider adapter knows its tools, and the core knows what a
// command means, so the adapter names the call without judging it. The detail the interface shows
// cuts a command at 512 characters, which is too short to judge it by.

/** A command longer than this is passed cut, and reads as one the core cannot follow. */
export const MAX_TOOL_CALL_COMMAND_CHARACTERS = 65_536;

export type HostedToolCall =
  /** A file edit, and whether the file is inside the session's own working directory. */
  | { readonly kind: "edit"; readonly path: string; readonly inside: boolean }
  /** A shell command; `background` when the call ended before the command did. */
  | { readonly kind: "shell"; readonly command: string; readonly background?: true }
  /** Any other call: `key` is equal for two calls with the same tool and input. */
  | { readonly kind: "other"; readonly key: string };
