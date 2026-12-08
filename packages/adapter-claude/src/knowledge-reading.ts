// Knowledge delivery for Claude Code (ADR-0687, delivery): which tool calls read, write, or run a
// consequential action, and how Claude Code's `PreToolUse` hook carries Lervo's answer. The package
// exports this module alone as `./knowledge`, so the terminal hook runtime reads tool calls
// without loading the adapter.
import { isAbsolute, resolve } from "node:path";

import type {
  KnowledgeDeliveryReading,
  KnowledgeToolCall,
  KnowledgeWrittenFile,
} from "@lervo/adapter-contract";
import {
  braceWords,
  namedPath,
  shellConsequentialActions,
  shellExecution,
  shellGitHubReadsOnly,
  shellGitHubUnread,
  shellNamedPaths,
  writtenFile,
} from "@lervo/adapter-contract/shell";

import { claudeWriteIntent } from "./hosted-claims.js";
import { claudeShellRewrite } from "./shell-rewrite.js";
import { claudeTurnToolResults } from "./transcript-tool-results.js";
import { claudeTurnMessages, claudeTurnPrompt } from "./transcript-turn-messages.js";

/**
 * Claude Code takes up to 10,000 characters of hook `additionalContext` into the model's context;
 * longer output is saved to a file and the model sees a 2,000-character preview.
 */
export const CLAUDE_CONTEXT_CHARACTER_LIMIT = 9000;
const WRITE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"] as const;
export const CLAUDE_KNOWLEDGE_TOOLS = ["Read", "Grep", "Glob", "Bash", ...WRITE_TOOLS].join("|");
const MAXIMUM_REASON_CHARACTERS = CLAUDE_CONTEXT_CHARACTER_LIMIT;

/** Shell commands that read every operand. */
const READS_OPERANDS = new Set(["cat", "head", "tail", "less", "more", "wc", "nl", "ls", "find"]);
/** Shell commands whose first operand is a pattern or script, and the rest are paths. */
const READS_AFTER_PATTERN = new Set(["grep", "rg", "egrep", "sed", "awk"]);

function stringField(input: unknown, name: string): string | null {
  const value = (input ?? {}) as Record<string, unknown>;
  return typeof value[name] === "string" && value[name] !== "" ? (value[name] as string) : null;
}

function absolute(path: string, directory: string): string | null {
  if (path.includes("$") || path.includes("`") || path.startsWith("~")) return null;
  return isAbsolute(path) ? resolve(path) : resolve(directory, path);
}

function shellReadPaths(words: readonly string[], directory: string): string[] {
  const [command, ...rest] = words;
  if (command === undefined) return [];
  const operands = rest.filter((word) => word !== "" && !word.startsWith("-"));
  if (command === "sed" && rest.some((word) => /^-[a-zA-Z]*i/u.test(word))) return [];
  const paths = READS_OPERANDS.has(command)
    ? operands
    : READS_AFTER_PATTERN.has(command)
      ? operands.slice(rest.some((word) => word === "-e" || word === "-f") ? 0 : 1)
      : [];
  return paths
    .map((path) => absolute(path, directory))
    .filter((path): path is string => path !== null);
}

/**
 * What one `Bash` command does: its reads, writes, and consequential actions, in order, in every
 * statement it runs, a `bash -c` script or a `$(…)` included (ADR-0743).
 */
function shellCalls(
  command: string,
  workingDirectory: string,
  earlier: readonly KnowledgeWrittenFile[],
): KnowledgeToolCall[] {
  const calls: KnowledgeToolCall[] = [];
  let directory = workingDirectory;
  for (const { words } of shellExecution(command, earlier).statements) {
    if (words[0] === "cd" && words[1] !== undefined) {
      directory = absolute(words[1], directory) ?? directory;
      continue;
    }
    const actions = shellConsequentialActions(words);
    if (actions.length > 0) {
      calls.push(...actions);
      continue;
    }
    const reads = shellReadPaths(words, directory);
    if (reads.length > 0) calls.push({ kind: "read", paths: reads });
  }
  const written = claudeWriteIntent("Bash", { command }, workingDirectory)?.targets ?? [];
  if (written.length > 0)
    calls.push({ kind: "write", paths: written.map((target) => target.path) });
  return calls;
}

/**
 * What a Claude Code tool call does for knowledge delivery. It reads only path fields and the
 * shell command, never file content.
 */
export function claudeKnowledgeToolCalls(
  toolName: string,
  input: unknown,
  workingDirectory: string,
  written: readonly KnowledgeWrittenFile[] = [],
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
    return command === null ? [] : shellCalls(command, workingDirectory, written);
  }
  return [];
}

/** The text a file tool writes into its file: the whole file, or the parts an edit replaces. */
function writtenText(toolName: string, input: unknown): string {
  if (toolName === "Write") return stringField(input, "content") ?? "";
  if (toolName === "Edit") return stringField(input, "new_string") ?? "";
  if (toolName === "NotebookEdit") return stringField(input, "new_source") ?? "";
  const edits = ((input ?? {}) as { edits?: unknown }).edits;
  return Array.isArray(edits)
    ? edits.map((edit: unknown) => stringField(edit, "new_string") ?? "").join("\n")
    : "";
}

/**
 * The files a Claude Code tool call surely writes (ADR-0761): a file tool's file, with the text it
 * writes, and the files a shell command writes, with the text where the command shows it, read
 * with the files earlier calls wrote so a script one of them wrote writes its files too.
 */
export function claudeWrittenFiles(
  toolName: string,
  input: unknown,
  earlier: readonly KnowledgeWrittenFile[] = [],
): KnowledgeWrittenFile[] {
  if (toolName === "Bash") {
    const command = stringField(input, "command");
    return command === null ? [] : [...shellExecution(command, earlier).written];
  }
  if (!(WRITE_TOOLS as readonly string[]).includes(toolName)) return [];
  const target = stringField(input, "file_path") ?? stringField(input, "notebook_path");
  const file = writtenFile(target ?? undefined, writtenText(toolName, input));
  return file === null ? [] : [file];
}

/** The tool fields that name a file or directory a Claude Code tool reads or writes. */
const PATH_FIELDS = ["file_path", "path", "notebook_path"] as const;
/** The field of a tool's input that holds a glob it matches from its `path`. */
const GLOB_FIELDS: Readonly<Record<string, string>> = { Glob: "pattern", Grep: "glob" };

/**
 * Every absolute path a Claude Code tool call reaches (ADR-0743): the directory it runs in, and
 * the paths its fields or its shell words name, with `~` read as `home`; for Glob, its pattern
 * from its directory, which a `path` denial matches as a glob.
 */
export function claudeNamedPaths(
  toolName: string,
  input: unknown,
  workingDirectory: string,
  home: string,
): string[] {
  if (toolName === "Bash") {
    const command = stringField(input, "command");
    if (command !== null) return shellNamedPaths(command, workingDirectory, home);
  }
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
 * Claude Code records each hook's added context as an `attachment` of type
 * `hook_additional_context`, whose `content` is what the model received, and names the hook in
 * `hookEvent`. A line that is not JSON, or any other record, contributes nothing; with `events`,
 * neither does a context another hook added.
 */
function hookContexts(
  transcriptLines: readonly string[],
  events: ReadonlySet<string> | null,
): string[] {
  const contexts: string[] = [];
  for (const line of transcriptLines) {
    if (!line.includes('"hook_additional_context"')) continue;
    let record: {
      type?: unknown;
      attachment?: { type?: unknown; hookEvent?: unknown; content?: unknown };
    };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }
    if (record.type !== "attachment" || record.attachment?.type !== "hook_additional_context")
      continue;
    if (events !== null && !events.has(String(record.attachment.hookEvent))) continue;
    const content = record.attachment.content;
    if (typeof content === "string") contexts.push(content);
    else if (Array.isArray(content))
      for (const part of content) if (typeof part === "string") contexts.push(part);
  }
  return contexts;
}

/** Every hook context Claude Code recorded as given to the model. */
export function claudeModelContexts(transcriptLines: readonly string[]): string[] {
  return hookContexts(transcriptLines, null);
}

/** The hooks that add context when a prompt arrives or a session starts (ADR-0798). */
const PROMPT_HOOK_EVENTS: ReadonlySet<string> = new Set(["UserPromptSubmit", "SessionStart"]);

/** The hook context Claude Code recorded as given with a prompt or at a session's start. */
export function claudeTurnPromptContexts(transcriptLines: readonly string[]): string[] {
  return hookContexts(transcriptLines, PROMPT_HOOK_EVENTS);
}

/** Claude Code's knowledge reading, for the terminal hook runtime. */
export const claudeKnowledge: KnowledgeDeliveryReading = {
  contextCharacterLimit: CLAUDE_CONTEXT_CHARACTER_LIMIT,
  knowledgeTools: CLAUDE_KNOWLEDGE_TOOLS,
  // A resume keeps the transcript, so the model still holds what it was given.
  contextResetSources: ["startup", "clear", "compact"],
  toolCalls: claudeKnowledgeToolCalls,
  namedPaths: claudeNamedPaths,
  writtenFiles: claudeWrittenFiles,
  githubUnread: (toolName, input, written = []) => {
    const command = toolName === "Bash" ? stringField(input, "command") : null;
    return command === null ? null : shellGitHubUnread(command, written);
  },
  githubReadsOnly: (toolName, input) => {
    const command = toolName === "Bash" ? stringField(input, "command") : null;
    return command !== null && shellGitHubReadsOnly(command);
  },
  modelContexts: claudeModelContexts,
  turnPromptContexts: claudeTurnPromptContexts,
  turnMessages: claudeTurnMessages,
  turnToolResults: claudeTurnToolResults,
  turnPrompt: claudeTurnPrompt,
  contextAnswer: (context) =>
    `${JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: context },
    })}\n`,
  denyAnswer: (reason) =>
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason.slice(0, MAXIMUM_REASON_CHARACTERS),
      },
    })}\n`,
  shellRewrite: claudeShellRewrite,
};
