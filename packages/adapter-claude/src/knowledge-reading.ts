// Knowledge delivery for Claude Code (ADR-0687, delivery): which tool calls read, write, or run a
// consequential action, and how Claude Code's `PreToolUse` hook carries Lervo's answer. The package
// exports this module alone as `./knowledge`, so the terminal hook runtime reads tool calls
// without loading the adapter.
import { isAbsolute, resolve } from "node:path";

import {
  HOOK_NO_ANSWER,
  type KnowledgeDeliveryReading,
  type KnowledgeToolCall,
  type KnowledgeTurnCall,
} from "@lervo/adapter-contract";
import { braceWords, namedPath, shellStatementCalls } from "@lervo/adapter-contract/shell";

import { claudeWriteIntent } from "./hosted-claims.js";
import { claudeOwnLinesStart } from "./hosted-session-continuation.js";
import { claudeShellRewrite } from "./shell-rewrite.js";
import { claudeSubagentTranscript } from "./transcript-activity.js";
import { claudeTurnToolResultReader } from "./transcript-tool-results.js";
import {
  claudeTurnMessages,
  claudeTurnPrompt,
  claudeTurnPromptText,
} from "./transcript-turn-messages.js";
import { claudeLineTime } from "./hosted-transcript-timed-lines.js";

/**
 * Claude Code takes up to 10,000 characters of hook `additionalContext` into the model's context;
 * longer output is saved to a file and the model sees a 2,000-character preview.
 */
export const CLAUDE_CONTEXT_CHARACTER_LIMIT = 9000;
/**
 * Of 131,586 hook answers in the transcripts of 2026-12-18 to 2026-12-29, the longest shown whole
 * had 9,998 characters and the shortest moved to a file 10,003.
 */
const CLAUDE_WHOLE_ANSWER_CHARACTERS = 9_998;
const READ_TOOLS = ["Read", "Grep", "Glob"] as const;
const WRITE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"] as const;
export const CLAUDE_KNOWLEDGE_TOOLS = [...READ_TOOLS, "Bash", ...WRITE_TOOLS].join("|");
const MAXIMUM_REASON_CHARACTERS = CLAUDE_CONTEXT_CHARACTER_LIMIT;

function stringField(input: unknown, name: string): string | null {
  const value = (input ?? {}) as Record<string, unknown>;
  return typeof value[name] === "string" && value[name] !== "" ? (value[name] as string) : null;
}

function absolute(path: string, directory: string): string | null {
  if (path.includes("$") || path.includes("`") || path.startsWith("~")) return null;
  return isAbsolute(path) ? resolve(path) : resolve(directory, path);
}

/**
 * What one `Bash` command does: its statements' reads, actions, and possible writes (ADR-0860), then
 * the files it plainly writes, by a tool such as `tee` or `sed -i` or a redirection.
 */
function shellCalls(command: string, workingDirectory: string): KnowledgeToolCall[] {
  const calls = shellStatementCalls(command, workingDirectory);
  const intent = claudeWriteIntent("Bash", { command }, workingDirectory)?.targets ?? [];
  if (intent.length === 0) return calls;
  // Both readings name redirected files: they are one write.
  const plain = (call: KnowledgeToolCall) => call.kind === "write" && call.possible !== true;
  const written = new Set(intent.map((target) => target.path));
  for (const call of calls)
    if (call.kind === "write" && plain(call)) for (const path of call.paths) written.add(path);
  return [...calls.filter((call) => !plain(call)), { kind: "write", paths: [...written] }];
}

/**
 * What a Claude Code tool call does for knowledge delivery. It reads only path fields and the
 * shell command, never file content.
 */
export function claudeKnowledgeToolCalls(
  toolName: string,
  input: unknown,
  workingDirectory: string,
): KnowledgeToolCall[] {
  if (toolName === "Read") {
    const path = stringField(input, "file_path");
    const target = path === null ? null : absolute(path, workingDirectory);
    return target === null ? [] : [{ kind: "read", paths: [target] }];
  }
  if (toolName === "Grep" || toolName === "Glob") {
    const target = absolute(stringField(input, "path") ?? ".", workingDirectory);
    return target === null ? [] : [{ kind: "read", paths: [target] }];
  }
  if ((WRITE_TOOLS as readonly string[]).includes(toolName)) {
    const targets = claudeWriteIntent(toolName, input, workingDirectory)?.targets ?? [];
    return targets.length === 0 ? [] : [{ kind: "write", paths: targets.map((t) => t.path) }];
  }
  if (toolName === "Bash") {
    const command = stringField(input, "command");
    return command === null ? [] : shellCalls(command, workingDirectory);
  }
  return [];
}

/** The tool fields that name a file or directory a Claude Code tool reads or writes. */
const PATH_FIELDS = ["file_path", "path", "notebook_path"] as const;
/** The field of a tool's input that holds a glob it matches from its `path`. */
const GLOB_FIELDS: Readonly<Record<string, string>> = { Glob: "pattern", Grep: "glob" };

/**
 * Every absolute path a Claude Code tool call names (ADR-0743): the directory it runs in, and the
 * paths its path fields name, with `~` read as `home`; for Glob, its pattern from its directory,
 * which a `path` denial matches as a glob. A shell command's text is not read (ADR-0808).
 */
export function claudeNamedPaths(
  toolName: string,
  input: unknown,
  workingDirectory: string,
  home: string,
): string[] {
  const paths = new Set([resolve(workingDirectory)]);
  for (const field of PATH_FIELDS) {
    const value = stringField(input, field);
    if (value === null) continue;
    paths.add(namedPath(value, home) ?? resolve(workingDirectory, value));
  }
  // Glob's pattern and Grep's `glob` match from the call's directory, so `old/**`, `o*/x`, or
  // `{o,}ld/x` from the checkout reaches `old`.
  const pattern = stringField(input, GLOB_FIELDS[toolName] ?? "");
  if (pattern !== null) {
    const from = stringField(input, "path") ?? ".";
    const directory = namedPath(from, home) ?? resolve(workingDirectory, from);
    for (const glob of braceWords(pattern))
      paths.add(namedPath(glob, home) ?? resolve(directory, glob));
  }
  return [...paths];
}

/**
 * A Claude Code tool call as the turn judgment reads it (ADR-0808): its name and its input as
 * written, a shell command whole. A file edit keeps only its path fields, so the content it writes
 * is never read; it and the read tools run no action.
 */
export function claudeTurnCall(toolName: string, input: unknown): KnowledgeTurnCall {
  const writes = (WRITE_TOOLS as readonly string[]).includes(toolName);
  const shown = writes
    ? Object.fromEntries(
        PATH_FIELDS.flatMap((field) => {
          const value = stringField(input, field);
          return value === null ? [] : [[field, value]];
        }),
      )
    : (input ?? {});
  return {
    text: `${toolName} ${JSON.stringify(shown)}`,
    filesOnly: writes || (READ_TOOLS as readonly string[]).includes(toolName),
  };
}

/**
 * Claude Code records each hook's added context as an `attachment` of type
 * `hook_additional_context`, whose `content` is what the model received, and a call a hook held as
 * that call's failed result, whose `content` is the reason the model received. A command that
 * printed the same words is not one: only a refused call names a `toolDenialKind`. A line that is
 * not JSON, or any other record, contributes nothing.
 */
export function claudeModelContexts(transcriptLines: readonly string[]): string[] {
  return hookContexts(transcriptLines).map(({ text }) => text);
}

/** The contexts Claude Code's `UserPromptSubmit` hooks added, among those the model received. */
export function claudePromptContexts(transcriptLines: readonly string[]): string[] {
  return hookContexts(transcriptLines)
    .filter(({ hookEvent }) => hookEvent === "UserPromptSubmit")
    .map(({ text }) => text);
}

/** Each text a hook gave the model, and the event the record names for it, if any. */
function hookContexts(transcriptLines: readonly string[]): { hookEvent: unknown; text: string }[] {
  const contexts: { hookEvent: unknown; text: string }[] = [];
  for (const line of transcriptLines) {
    if (!line.includes('"hook_additional_context"') && !line.includes('"toolDenialKind"')) continue;
    let record: {
      type?: unknown;
      attachment?: { type?: unknown; hookEvent?: unknown; content?: unknown };
      toolDenialKind?: unknown;
      message?: { content?: unknown };
    } | null;
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }
    if (record?.type === "user" && typeof record.toolDenialKind === "string") {
      for (const text of heldCallReasons(record.message?.content))
        contexts.push({ hookEvent: "PreToolUse", text });
      continue;
    }
    if (record?.type !== "attachment" || record.attachment?.type !== "hook_additional_context")
      continue;
    const { content, hookEvent } = record.attachment;
    for (const text of Array.isArray(content) ? (content as unknown[]) : [content])
      if (typeof text === "string") contexts.push({ hookEvent, text });
  }
  return contexts;
}

/** How Claude Code starts the result of a call a pre-tool hook held, before the hook's reason. */
const HELD_CALL_RESULT = /^PreToolUse:\S+ hook error: /u;

/** The reasons among one refused call's results that a pre-tool hook gave. */
function heldCallReasons(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return (content as ({ type?: unknown; is_error?: unknown; content?: unknown } | null)[]).flatMap(
    (part) =>
      part?.type === "tool_result" &&
      part.is_error === true &&
      typeof part.content === "string" &&
      HELD_CALL_RESULT.test(part.content)
        ? [part.content.replace(HELD_CALL_RESULT, "")]
        : [],
  );
}

/** Whether Claude Code recorded an `assistant` message of the session itself. */
export function claudeModelReplied(transcriptLines: readonly string[]): boolean {
  return transcriptLines.some((line) => {
    if (!line.includes('"assistant"')) return false;
    try {
      const record = JSON.parse(line) as { type?: unknown; isSidechain?: unknown } | null;
      return record?.type === "assistant" && record.isSidechain !== true;
    } catch {
      return false;
    }
  });
}

/** The calls Claude Code recorded a result for: each `tool_result` a `user` record holds. */
export function claudeAnsweredCalls(transcriptLines: readonly string[]): string[] {
  return transcriptLines.flatMap((line) => {
    if (!line.includes('"tool_result"')) return [];
    let record: { type?: unknown; message?: { content?: unknown } } | null;
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      return [];
    }
    const content = record?.type === "user" ? record.message?.content : null;
    if (!Array.isArray(content)) return [];
    return (content as ({ type?: unknown; tool_use_id?: unknown } | null)[]).flatMap((part) =>
      part?.type === "tool_result" && typeof part.tool_use_id === "string"
        ? [part.tool_use_id]
        : [],
    );
  });
}

/**
 * How Claude Code 2.1.358 writes the prompt that tells of an ended background task; its
 * `UserPromptSubmit` hook gets these blocks and nothing around them.
 */
const TASK_NOTICES =
  /^\s*(?:<task-notification>(?:(?!<\/?task-notification>)[\s\S])*<\/task-notification>\s*)+$/u;

/** Claude Code's knowledge reading, for the terminal hook runtime. */
export const claudeKnowledge: KnowledgeDeliveryReading = {
  contextCharacterLimit: CLAUDE_CONTEXT_CHARACTER_LIMIT,
  wholeAnswerCharacters: CLAUDE_WHOLE_ANSWER_CHARACTERS,
  knowledgeTools: CLAUDE_KNOWLEDGE_TOOLS,
  // A resume keeps the transcript, so the model still holds what it was given. A fork has a new
  // session ID, whose delivered set is empty, so what its copied context holds comes once more.
  contextResetSources: ["startup", "clear", "compact", "fork"],
  // Claude Code 2.1.358 did in a compaction it started itself and in one asked for with `/compact`.
  compactionTakesInstruction: true,
  providerNotice: (prompt) => TASK_NOTICES.test(prompt),
  // Claude Code 2.1.358 gave the hooks before and after `/clear` the same number, its own process's.
  sessionProcess: ({ CLAUDE_PID: process }) =>
    process !== undefined && /^\d{1,10}$/u.test(process) ? process : null,
  ownLinesStart: claudeOwnLinesStart,
  toolCalls: claudeKnowledgeToolCalls,
  turnCall: claudeTurnCall,
  // `Read` shows the file's text, or the range it asked for; `Grep` and `Glob` show names, counts,
  // or matching lines.
  textShown: (call) => call.toolName === "Read" && call.ran && call.error === false,
  namedPaths: claudeNamedPaths,
  modelContexts: claudeModelContexts,
  promptContexts: claudePromptContexts,
  modelReplied: claudeModelReplied,
  answeredCalls: claudeAnsweredCalls,
  subagentTranscript: claudeSubagentTranscript,
  turnMessages: claudeTurnMessages,
  lineTime: claudeLineTime,
  turnToolResultReader: claudeTurnToolResultReader,
  turnPrompt: claudeTurnPrompt,
  turnPromptText: claudeTurnPromptText,
  contextAnswer: (context) =>
    `${JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: context },
    })}\n`,
  batchAnswer: (context) =>
    `${JSON.stringify({
      hookSpecificOutput: { hookEventName: "PostToolBatch", additionalContext: context },
    })}\n`,
  denyAnswer: (reason) =>
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason.slice(0, MAXIMUM_REASON_CHARACTERS),
      },
    })}\n`,
  pausingAnswer: (answer, reason) => {
    const given = answer === HOOK_NO_ANSWER ? {} : (JSON.parse(answer) as object);
    return `${JSON.stringify({ ...given, continue: false, stopReason: reason })}\n`;
  },
  shellRewrite: claudeShellRewrite,
};
