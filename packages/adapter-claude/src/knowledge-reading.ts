// Knowledge delivery for Claude Code (ADR-0687, delivery): which tool calls read, write, or run a
// consequential action, and how Claude Code's `PreToolUse` hook carries Lervo's answer. The package
// exports this module alone as `./knowledge`, so the terminal hook runtime reads tool calls
// without loading the adapter.
import { isAbsolute, resolve } from "node:path";

import type { KnowledgeDeliveryReading, KnowledgeToolCall } from "@lervo/adapter-contract";

import { claudeWriteIntent } from "./hosted-claims.js";
import { shellStatements } from "./shell-statements.js";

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

/**
 * A statement's command and its words, without leading variable assignments or redirections:
 * a redirection's file is written or fed in, never an operand the command reads.
 */
function commandWords(statement: readonly string[]): string[] {
  const words: string[] = [];
  for (let at = 0; at < statement.length; at += 1) {
    const redirect = /^\d*(?:&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<)(.*)$/u.exec(statement[at]!);
    if (redirect === null) words.push(statement[at]!);
    else if (redirect[1] === "") at += 1;
  }
  let first = 0;
  while (first < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[first]!)) first += 1;
  return words.slice(first);
}

/** `git`'s subcommand after its global options, such as `-C <dir>` and `-c <name>=<value>`. */
function gitSubcommand(words: readonly string[]): string | undefined {
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-C" || word === "-c" || word === "--git-dir" || word === "--work-tree") at += 1;
    else if (!word.startsWith("-")) return word;
  }
  return undefined;
}

function shellAction(words: readonly string[]): KnowledgeToolCall | null {
  const [command, first, second] = words;
  if (command === "git") {
    const subcommand = gitSubcommand(words);
    if (subcommand === "commit") return { kind: "action", action: "commit" };
    if (subcommand === "push") return { kind: "action", action: "push" };
  }
  if (command === "gh" && first === "pr" && second === "merge")
    return { kind: "action", action: "merge" };
  if (command === "lervo" && first === "assignment" && second === "claim")
    return { kind: "action", action: "claim" };
  return null;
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

/** What one `Bash` command does: its reads, writes, and consequential actions, in order. */
function shellCalls(command: string, workingDirectory: string): KnowledgeToolCall[] {
  const calls: KnowledgeToolCall[] = [];
  let directory = workingDirectory;
  for (const statement of shellStatements(command)) {
    const words = commandWords(statement.words);
    if (words[0] === "cd" && words[1] !== undefined) {
      directory = absolute(words[1], directory) ?? directory;
      continue;
    }
    const action = shellAction(words);
    if (action !== null) {
      calls.push(action);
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

/**
 * Claude Code records each hook's added context as an `attachment` of type
 * `hook_additional_context`, whose `content` is what the model received. A line that is not JSON,
 * or any other record, contributes nothing.
 */
export function claudeModelContexts(transcriptLines: readonly string[]): string[] {
  const contexts: string[] = [];
  for (const line of transcriptLines) {
    if (!line.includes('"hook_additional_context"')) continue;
    let record: { type?: unknown; attachment?: { type?: unknown; content?: unknown } };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }
    if (record.type !== "attachment" || record.attachment?.type !== "hook_additional_context")
      continue;
    const content = record.attachment.content;
    if (typeof content === "string") contexts.push(content);
    else if (Array.isArray(content))
      for (const part of content) if (typeof part === "string") contexts.push(part);
  }
  return contexts;
}

/** Claude Code's knowledge reading, for the terminal hook runtime. */
export const claudeKnowledge: KnowledgeDeliveryReading = {
  contextCharacterLimit: CLAUDE_CONTEXT_CHARACTER_LIMIT,
  knowledgeTools: CLAUDE_KNOWLEDGE_TOOLS,
  // A resume keeps the transcript, so the model still holds what it was given.
  contextResetSources: ["startup", "clear", "compact"],
  toolCalls: claudeKnowledgeToolCalls,
  modelContexts: claudeModelContexts,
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
};
