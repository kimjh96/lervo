// A turn's tool calls with their results from a Codex rollout file (ADR-0761). Codex records a
// call the model makes as a `response_item` (`function_call` with JSON `arguments`, or
// `custom_tool_call` with a text `input`) and its result as a later `function_call_output` or
// `custom_tool_call_output` that names the same `call_id`. In code mode the model makes one `exec`
// call whose script calls the tools, so those calls are read from the items Codex records as
// completed (`CommandExecution`, `FileChange`); a direct call's item has the call's ID and is the
// same call. Both are read in the shape Codex gives the pre-tool hook: a shell command as `Bash`,
// a patch as `apply_patch`. An item of another thread is a subagent's, not the agent's.
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { KnowledgeTurnToolResult } from "@lervo/adapter-contract";

/**
 * The starts of the text Codex gives the model for a call its `PreToolUse` hook refused, as the
 * Codex 0.174.0 binary carries them. Such a call never ran. Only a result that starts with one
 * is refused: a command that ran may print the same words later or after a space, and a
 * refusal read as run shows as a miss, where a run read as refused would hide one.
 */
const BLOCKED = ["Command blocked by PreToolUse hook: ", "Tool call blocked by PreToolUse hook: "];

/** Whether a completed item's status marks its result as an error; another status marks none. */
const ITEM_ERROR: Readonly<Record<string, boolean>> = {
  completed: false,
  failed: true,
  declined: true,
};

type Fields = Record<string, unknown>;

interface Call {
  readonly toolName: string;
  readonly input: unknown;
  readonly workingDirectory: string | null;
  readonly calledAt: string | null;
}

const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {};
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** A result's text: a string, or the text of each part, joined by newlines. */
function resultText(output: unknown): string {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return "";
  return output.flatMap((part) => text(fields(part).text) ?? []).join("\n");
}

/** An ISO time from epoch milliseconds, or null. */
function isoTime(milliseconds: unknown): string | null {
  return typeof milliseconds === "number" && Number.isFinite(milliseconds)
    ? new Date(milliseconds).toISOString()
    : null;
}

/** The directory a `cwd` names, as a path or a `file:` URL, or null. */
function directory(cwd: unknown): string | null {
  const written = text(cwd);
  if (written === null) return null;
  if (written.startsWith("file:")) {
    try {
      return fileURLToPath(written);
    } catch {
      return null;
    }
  }
  return isAbsolute(written) ? written : null;
}

/**
 * A direct call as the pre-tool hook reads it, or null for a tool the hook does not read: a shell
 * command (`exec_command`'s `cmd`, `shell`'s argument vector) as `Bash`, a patch as `apply_patch`.
 */
function directCall(payload: Fields, cwd: string | null): Omit<Call, "calledAt"> | null {
  if (payload.type === "custom_tool_call")
    return payload.name === "apply_patch" && typeof payload.input === "string"
      ? { toolName: "apply_patch", input: { command: payload.input }, workingDirectory: cwd }
      : null;
  if (payload.name !== "exec_command" && payload.name !== "shell") return null;
  let args: Fields;
  try {
    args = fields(JSON.parse(text(payload.arguments) ?? ""));
  } catch {
    return null;
  }
  const command = payload.name === "exec_command" ? args.cmd : args.command;
  if (typeof command !== "string" && !Array.isArray(command)) return null;
  const workdir = text(args.workdir);
  return {
    toolName: "Bash",
    input: { command },
    workingDirectory:
      workdir === null || workdir.includes("\0")
        ? cwd
        : isAbsolute(workdir)
          ? workdir
          : cwd === null
            ? null
            : resolve(cwd, workdir),
  };
}

/** A completed item's changes as the patch text that makes them, for the patch reading. */
function patchText(changes: unknown): string {
  const lines = ["*** Begin Patch"];
  for (const [path, change] of Object.entries(fields(changes))) {
    const { type, content, unified_diff: diff, move_path: moveTo } = fields(change);
    if (type === "add") {
      lines.push(`*** Add File: ${path}`);
      lines.push(...(text(content) ?? "").split("\n").map((line) => `+${line}`));
    } else if (type === "delete") lines.push(`*** Delete File: ${path}`);
    else if (type === "update") {
      lines.push(`*** Update File: ${path}`);
      if (text(moveTo) !== null) lines.push(`*** Move to: ${text(moveTo)}`);
      lines.push(...(text(diff) ?? "").split("\n"));
    }
  }
  lines.push("*** End Patch");
  return lines.join("\n");
}

/** A completed item a code-mode script ran, with its result, or null for any other item. */
function itemResult(payload: Fields, answered: string | null): KnowledgeTurnToolResult | null {
  const item = fields(payload.item);
  const timing = {
    ran: item.status !== "declined",
    error: ITEM_ERROR[String(item.status)] ?? null,
    calledAt: isoTime(payload.started_at_ms),
    answeredAt: isoTime(payload.completed_at_ms) ?? answered,
  };
  if (item.type === "CommandExecution") {
    const command = item.command;
    if (typeof command !== "string" && !Array.isArray(command)) return null;
    return {
      toolName: "Bash",
      input: { command },
      workingDirectory: directory(item.cwd),
      output: text(item.aggregated_output) ?? "",
      ...timing,
    };
  }
  if (item.type !== "FileChange") return null;
  return {
    toolName: "apply_patch",
    input: { command: patchText(item.changes) },
    workingDirectory: null,
    output: [text(item.stdout), text(item.stderr)].filter((part) => part).join("\n"),
    ...timing,
  };
}

/** What a reader carries from one part of a stretch to the next. */
interface ReaderState {
  /** The direct calls not yet answered, by call ID. */
  readonly calls: Map<string, Call>;
  /** The IDs of direct calls already answered, so their completed items are not read twice. */
  readonly answered: Set<string>;
  cwd: string | null;
  thread: string | null;
}

/**
 * A reader of one turn's stretch of a Codex rollout, given in parts of whole lines: each part
 * returns the agent's own calls it answers, in the order they were made, each with its result. A
 * direct call not yet answered is kept for a later part. A line that does not parse contributes
 * nothing.
 */
export function codexTurnToolResultReader(): (
  transcriptLines: readonly string[],
) => KnowledgeTurnToolResult[] {
  const state: ReaderState = { calls: new Map(), answered: new Set(), cwd: null, thread: null };
  return (transcriptLines) => readLines(transcriptLines, state);
}

function readLines(
  transcriptLines: readonly string[],
  state: ReaderState,
): KnowledgeTurnToolResult[] {
  const { calls, answered } = state;
  const results: KnowledgeTurnToolResult[] = [];
  for (const line of transcriptLines) {
    let record: Fields;
    try {
      record = fields(JSON.parse(line));
    } catch {
      continue;
    }
    const payload = fields(record.payload);
    const at = text(record.timestamp);
    if (record.type === "turn_context") state.cwd = directory(payload.cwd) ?? state.cwd;
    if (record.type === "event_msg" && payload.type === "item_completed") {
      const of = text(payload.thread_id);
      state.thread ??= of;
      const id = text(fields(payload.item).id);
      if (of !== null && of !== state.thread) continue;
      if (id !== null && (calls.has(id) || answered.has(id))) continue;
      const result = itemResult(payload, at);
      if (result !== null) results.push(result);
      continue;
    }
    if (record.type !== "response_item") continue;
    const id = text(payload.call_id);
    if (id === null) continue;
    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const call = directCall(payload, state.cwd);
      if (call !== null) calls.set(id, { ...call, calledAt: at });
      continue;
    }
    if (payload.type !== "function_call_output" && payload.type !== "custom_tool_call_output")
      continue;
    const call = calls.get(id);
    if (call === undefined) continue;
    calls.delete(id);
    answered.add(id);
    const output = resultText(payload.output);
    results.push({
      ...call,
      output,
      ran: !BLOCKED.some((start) => output.startsWith(start)),
      // A direct call's output carries no error mark: a command's exit code is in its text.
      error: null,
      answeredAt: at,
    });
  }
  return results;
}
