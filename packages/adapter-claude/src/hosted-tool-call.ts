// Claude Code's tool calls as the core judges them (Lervo ADE rooms, "Bounds"): which are file
// edits and shell commands, and whether an edit stays in the session's own working directory.
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";

import { type HostedToolCall, MAX_TOOL_CALL_COMMAND_CHARACTERS } from "@lervo/adapter-contract";

import { fields, text } from "./hosted-tool-counts.js";
import type { ClaudeToolCall } from "./hosted-tool-detail.js";

const EDITS: ReadonlySet<string> = new Set(["Edit", "MultiEdit", "NotebookEdit", "Write"]);

function inside(path: string, workingDirectory: string | undefined): boolean {
  if (workingDirectory === undefined) return false;
  const from = relative(workingDirectory, resolve(workingDirectory, path));
  return from !== "" && from !== ".." && !from.startsWith("../") && !isAbsolute(from);
}

/** What a finished call acted on. */
export function claudeToolCall(
  call: ClaudeToolCall,
  workingDirectory: string | undefined,
): HostedToolCall {
  const input = fields(call.input) ?? {};
  const path = text(input.file_path) ?? text(input.notebook_path);
  if (EDITS.has(call.name) && path !== undefined)
    return { kind: "edit", path, inside: inside(path, workingDirectory) };
  const command = text(input.command);
  if (call.name === "Bash" && command !== undefined)
    return {
      kind: "shell",
      command: command.slice(0, MAX_TOOL_CALL_COMMAND_CHARACTERS),
      ...(input.run_in_background === true ? { background: true as const } : {}),
    };
  const key = createHash("sha256")
    .update(JSON.stringify([call.name, call.input]))
    .digest("hex");
  return { kind: "other", key };
}
