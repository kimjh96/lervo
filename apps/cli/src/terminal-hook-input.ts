import { SESSION_START_SOURCES } from "@lervo/repository-knowledge";

import type {
  ParsedPostToolBatchInput,
  ParsedPostToolUseInput,
  ParsedPreToolUseInput,
  ParsedPreCompactInput,
  ParsedSessionStartInput,
  ParsedTerminalHookInput,
} from "./terminal-hook-contract.js";
import { TerminalHookInputError } from "./terminal-hook-input-problem.js";

const PROMPT_MAXIMUM_LENGTH = 64 * 1024;

/**
 * ADR-0635: a prompt is never refused for its text. An image-only message has empty text, and a
 * long paste is cut to the bound the hook reads, never split inside a surrogate pair.
 */
function boundedPrompt(prompt: string): string {
  if (prompt.length <= PROMPT_MAXIMUM_LENGTH) return prompt;
  const cut = prompt.slice(0, PROMPT_MAXIMUM_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** A prompt or Stop hook input; a `SessionStart` or tool input is refused here. */
export function parseTerminalHookInput(value: string): ParsedTerminalHookInput {
  const input = parseTerminalHookIngress(value);
  if (
    input.event === "SessionStart" ||
    input.event === "PreCompact" ||
    input.event === "PreToolUse" ||
    input.event === "PostToolUse" ||
    input.event === "PostToolBatch"
  )
    throw new TerminalHookInputError("hook_event_unsupported");
  return input;
}

const MAXIMUM_INPUT_BYTES = 256 * 1024;
/** The longest path a hook input may name. */
const MAXIMUM_PATH_CHARACTERS = 4096;

function parsedJson(value: string): unknown {
  if (value.trim() === "") throw new TerminalHookInputError("hook_input_empty");
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new TerminalHookInputError("hook_input_not_json", { cause: error });
  }
}

/**
 * An input past the bound, which only a batch may be: it brings every result of its calls, and
 * nothing here reads them (ADR-1075).
 */
function oversizedBatch(value: string): unknown {
  let parsed: { hook_event_name?: unknown } | null = null;
  try {
    parsed = JSON.parse(value) as { hook_event_name?: unknown } | null;
  } catch {
    // Too large says more than what the text is not.
  }
  if (parsed?.hook_event_name !== "PostToolBatch")
    throw new TerminalHookInputError("hook_input_too_large");
  return parsed;
}

/** Any hook input the terminal runtime answers, including `SessionStart` and tool calls. */
export function parseTerminalHookIngress(
  value: string,
):
  | ParsedTerminalHookInput
  | ParsedSessionStartInput
  | ParsedPreCompactInput
  | ParsedPreToolUseInput
  | ParsedPostToolUseInput
  | ParsedPostToolBatchInput {
  const oversized = Buffer.byteLength(value) > MAXIMUM_INPUT_BYTES;
  const parsed = (oversized ? oversizedBatch(value) : parsedJson(value)) as {
    hook_event_name?: unknown;
    source?: unknown;
    trigger?: unknown;
    session_id?: unknown;
    turn_id?: unknown;
    prompt?: unknown;
    stop_hook_active?: unknown;
    last_assistant_message?: unknown;
    transcript_path?: unknown;
    tool_name?: unknown;
    tool_input?: unknown;
    tool_use_id?: unknown;
    permission_mode?: unknown;
    cwd?: unknown;
    agent_id?: unknown;
  };
  if (
    parsed?.hook_event_name !== "PostToolBatch" &&
    parsed?.hook_event_name !== "UserPromptSubmit" &&
    parsed?.hook_event_name !== "Stop" &&
    parsed?.hook_event_name !== "SessionStart" &&
    parsed?.hook_event_name !== "PreCompact" &&
    parsed?.hook_event_name !== "PreToolUse" &&
    parsed?.hook_event_name !== "PostToolUse" &&
    parsed?.hook_event_name !== "PostToolUseFailure"
  )
    throw new TerminalHookInputError("hook_event_unsupported");
  if (
    typeof parsed.session_id !== "string" ||
    parsed.session_id.trim() === "" ||
    parsed.session_id.length > 512
  )
    throw new TerminalHookInputError("hook_session_invalid");
  if (
    parsed.hook_event_name === "PreToolUse" ||
    parsed.hook_event_name === "PostToolUse" ||
    parsed.hook_event_name === "PostToolUseFailure"
  ) {
    if (typeof parsed.tool_name !== "string" || !/^[A-Za-z][\w-]{0,127}$/u.test(parsed.tool_name))
      throw new TerminalHookInputError("hook_tool_name_invalid");
    const workingDirectory = workingDirectoryOf(parsed);
    if (parsed.hook_event_name !== "PreToolUse")
      return {
        event: "PostToolUse",
        // A call that failed ends too; `PostToolUseFailure` closes what its start opened.
        failed: parsed.hook_event_name === "PostToolUseFailure",
        providerSessionId: parsed.session_id,
        toolName: parsed.tool_name,
        toolInput: parsed.tool_input,
        toolUseId:
          typeof parsed.tool_use_id === "string" && parsed.tool_use_id.length <= 512
            ? parsed.tool_use_id
            : null,
        workingDirectory,
      };
    return {
      event: "PreToolUse",
      providerSessionId: parsed.session_id,
      toolName: parsed.tool_name,
      toolInput: parsed.tool_input,
      toolUseId:
        typeof parsed.tool_use_id === "string" && parsed.tool_use_id.length <= 512
          ? parsed.tool_use_id
          : null,
      workingDirectory,
      ...(typeof parsed.transcript_path === "string" &&
      parsed.transcript_path.length <= MAXIMUM_PATH_CHARACTERS &&
      !parsed.transcript_path.includes("\0")
        ? { transcriptPath: parsed.transcript_path }
        : {}),
      ...(typeof parsed.permission_mode === "string" &&
      /^[A-Za-z]{1,32}$/u.test(parsed.permission_mode)
        ? { permissionMode: parsed.permission_mode }
        : {}),
      ...subagentOf(parsed),
    };
  }
  if (parsed.hook_event_name === "PostToolBatch")
    return {
      event: "PostToolBatch",
      providerSessionId: parsed.session_id,
      workingDirectory: workingDirectoryOf(parsed),
    };
  if (parsed.hook_event_name === "PreCompact") return preCompactInput(parsed, parsed.session_id);
  if (parsed.hook_event_name === "SessionStart")
    return {
      event: "SessionStart",
      providerSessionId: parsed.session_id,
      // An unknown or missing source still starts an epoch, as a new session.
      source:
        typeof parsed.source === "string" &&
        SESSION_START_SOURCES.some((source) => source === parsed.source)
          ? (parsed.source as ParsedSessionStartInput["source"])
          : "startup",
      ...subagentOf(parsed),
      ...(typeof parsed.transcript_path === "string" &&
      parsed.transcript_path.length <= MAXIMUM_PATH_CHARACTERS
        ? { transcriptPath: parsed.transcript_path }
        : {}),
    };
  if (
    parsed.turn_id !== undefined &&
    (typeof parsed.turn_id !== "string" ||
      parsed.turn_id.trim() === "" ||
      parsed.turn_id.length > 512)
  )
    throw new TerminalHookInputError("hook_turn_invalid");
  if (parsed.hook_event_name === "UserPromptSubmit" && typeof parsed.prompt !== "string")
    throw new TerminalHookInputError("hook_prompt_missing");
  if (
    parsed.hook_event_name === "Stop" &&
    parsed.stop_hook_active !== undefined &&
    typeof parsed.stop_hook_active !== "boolean"
  )
    throw new TerminalHookInputError("hook_stop_state_invalid");
  if (
    parsed.hook_event_name === "Stop" &&
    parsed.last_assistant_message !== undefined &&
    parsed.last_assistant_message !== null &&
    typeof parsed.last_assistant_message !== "string"
  )
    throw new TerminalHookInputError("hook_completion_invalid");
  return {
    event: parsed.hook_event_name,
    providerSessionId: parsed.session_id,
    providerTurnId: typeof parsed.turn_id === "string" ? parsed.turn_id : null,
    stopHookActive: parsed.stop_hook_active === true,
    ...(typeof parsed.transcript_path === "string" &&
    parsed.transcript_path.length <= MAXIMUM_PATH_CHARACTERS &&
    !parsed.transcript_path.includes("\0")
      ? { transcriptPath: parsed.transcript_path }
      : {}),
    ...(typeof parsed.prompt === "string" ? { prompt: boundedPrompt(parsed.prompt) } : {}),
    ...(parsed.last_assistant_message === null || typeof parsed.last_assistant_message === "string"
      ? { lastAssistantMessage: parsed.last_assistant_message }
      : {}),
  };
}

/** The absolute directory a hook input names as the session's, or null when it names none. */
const workingDirectoryOf = ({ cwd }: { cwd?: unknown }): string | null =>
  typeof cwd === "string" &&
  cwd.startsWith("/") &&
  cwd.length <= MAXIMUM_PATH_CHARACTERS &&
  !cwd.includes("\0")
    ? cwd
    : null;

/** A hook that runs inside a subagent carries the subagent's id with the main session's id. */
const subagentOf = ({ agent_id: id }: { agent_id?: unknown }): { subagentId?: string } =>
  typeof id === "string" && id.trim() !== "" && id.length <= 512 ? { subagentId: id } : {};

/** A `PreCompact` (ADR-0726 decision 0): an unknown trigger reads as Claude's automatic one. */
function preCompactInput(
  parsed: { trigger?: unknown; transcript_path?: unknown; agent_id?: unknown },
  providerSessionId: string,
): ParsedPreCompactInput {
  return {
    event: "PreCompact",
    providerSessionId,
    trigger: parsed.trigger === "manual" ? "manual" : "auto",
    ...subagentOf(parsed),
    ...(typeof parsed.transcript_path === "string" &&
    parsed.transcript_path.length <= MAXIMUM_PATH_CHARACTERS
      ? { transcriptPath: parsed.transcript_path }
      : {}),
  };
}
