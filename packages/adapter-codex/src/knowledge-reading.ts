// Knowledge delivery for Codex (ADR-0687, delivery): which tool calls write or run a consequential
// action, and how Codex's `PreToolUse` hook carries Lervo's answer. Codex sends shell commands as
// `Bash` and file edits as `apply_patch`, with the same output shape as Claude Code. The package
// exports this module alone as `./knowledge`, so the terminal hook runtime reads tool calls
// without loading the adapter. Codex runs a repository's hooks only in a path its owner trusted;
// Lervo never asks for that trust, so a session whose hook never runs stays
// `consequential_action_only` (Orin's condition 2).
import { isAbsolute, resolve } from "node:path";

import type {
  KnowledgeDeliveryReading,
  KnowledgeToolCall,
  KnowledgeWrittenFile,
} from "@lervo/adapter-contract";
import {
  shellConsequentialActions,
  shellExecution,
  shellGitHubReadsOnly,
  shellGitHubUnread,
  shellNamedPaths,
  writtenFile,
} from "@lervo/adapter-contract/shell";

import { codexTurnToolResults } from "./transcript-tool-results.js";

/**
 * Lervo's bound on what it asks Codex to take into the model's context. Codex's own limit is a
 * per-hook setting Lervo does not read, so this stays well under any default.
 */
export const CODEX_CONTEXT_CHARACTER_LIMIT = 4000;
export const CODEX_KNOWLEDGE_TOOLS = "Bash|apply_patch";

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gmu;

function strings(input: unknown): string[] {
  if (typeof input === "string") return [input];
  if (Array.isArray(input)) return input.flatMap(strings);
  if (typeof input === "object" && input !== null) return Object.values(input).flatMap(strings);
  return [];
}

/** The files an `apply_patch` call adds, updates, deletes, or moves to; never their content. */
function patchedPaths(input: unknown, workingDirectory: string): string[] {
  const paths = new Set<string>();
  for (const text of strings(input))
    for (const match of text.matchAll(PATCH_FILE)) {
      const path = (match[1] ?? match[2]!).trim();
      if (path !== "" && !path.includes("\0"))
        paths.add(isAbsolute(path) ? resolve(path) : resolve(workingDirectory, path));
    }
  return [...paths];
}

/** One argument vector word as shell text that reads back as the same word. */
function quoted(word: string): string {
  return /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The shell command of a `Bash` call: a string, or the words of an argument vector, each quoted,
 * so `["bash", "-lc", "gh pr review 1"]` reads as the script it runs, not as `bash -lc gh`.
 */
function shellCommand(input: unknown): string | null {
  const command = (input ?? {}) as { command?: unknown };
  if (typeof command.command === "string") return command.command;
  if (Array.isArray(command.command) && command.command.every((word) => typeof word === "string"))
    return (command.command as string[]).map(quoted).join(" ");
  return null;
}

/**
 * What a Codex tool call does for knowledge delivery: the consequential actions a shell command
 * runs, in order, and the files a patch writes. A shell read is not classified, so it brings only
 * the rules that apply to every action.
 */
export function codexKnowledgeToolCalls(
  toolName: string,
  input: unknown,
  workingDirectory: string,
  written: readonly KnowledgeWrittenFile[] = [],
): KnowledgeToolCall[] {
  if (toolName === "apply_patch") {
    const paths = patchedPaths(input, workingDirectory);
    return paths.length === 0 ? [] : [{ kind: "write", paths }];
  }
  if (toolName !== "Bash") return [];
  const command = shellCommand(input);
  if (command === null) return [];
  return shellExecution(command, written).statements.flatMap(({ words }) =>
    shellConsequentialActions(words),
  );
}

/** A patch's file header, or where it moves the file it updates. */
const PATCH_HEADER = /^\*\*\* (Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/u;

/**
 * The files a Codex tool call surely writes (ADR-0761): each file a patch adds or updates, with
 * the lines it adds, and the files a shell command writes, with the text where it shows it, read
 * with the files earlier calls wrote so a script one of them wrote writes its files too.
 */
export function codexWrittenFiles(
  toolName: string,
  input: unknown,
  earlier: readonly KnowledgeWrittenFile[] = [],
): KnowledgeWrittenFile[] {
  if (toolName === "Bash") {
    const command = shellCommand(input);
    return command === null ? [] : [...shellExecution(command, earlier).written];
  }
  if (toolName !== "apply_patch") return [];
  const files: { target: string; lines: string[] }[] = [];
  for (const text of strings(input)) {
    let file: { target: string; lines: string[] } | null = null;
    for (const line of text.split("\n")) {
      const header = PATCH_HEADER.exec(line);
      if (header?.[3] !== undefined && file !== null) file.target = header[3].trim();
      else if (header !== null) {
        file = header[1] === "Delete" ? null : { target: header[2]!.trim(), lines: [] };
        if (file !== null) files.push(file);
      } else if (file !== null && line.startsWith("+")) file.lines.push(line.slice(1));
    }
  }
  return files.flatMap(({ target, lines }) => writtenFile(target, lines.join("\n")) ?? []);
}

/**
 * Every absolute path a Codex tool call reaches (ADR-0743): the directory it runs in, the files a
 * patch writes, and the absolute or home paths of a shell command's words, with `~` read as `home`.
 */
export function codexNamedPaths(
  toolName: string,
  input: unknown,
  workingDirectory: string,
  home: string,
): string[] {
  if (toolName === "apply_patch")
    return [...new Set([resolve(workingDirectory), ...patchedPaths(input, workingDirectory)])];
  const command = toolName === "Bash" ? shellCommand(input) : null;
  return command === null
    ? [resolve(workingDirectory)]
    : shellNamedPaths(command, workingDirectory, home);
}

const answer = (hookSpecificOutput: Record<string, string>) =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...hookSpecificOutput } })}\n`;

/**
 * Codex's knowledge reading, for the terminal hook runtime. It has no `shellRewrite`: Codex takes
 * a replaced command only with `permissionDecision: "allow"`, which would skip its own approval
 * policy (ADR-0717).
 */
export const codexKnowledge: KnowledgeDeliveryReading = {
  contextCharacterLimit: CODEX_CONTEXT_CHARACTER_LIMIT,
  knowledgeTools: CODEX_KNOWLEDGE_TOOLS,
  // Lervo observes no Codex compaction, so each prompt carries its most relevant rules again.
  contextResetSources: "each_prompt",
  toolCalls: codexKnowledgeToolCalls,
  namedPaths: codexNamedPaths,
  writtenFiles: codexWrittenFiles,
  turnToolResults: codexTurnToolResults,
  githubUnread: (toolName, input, written = []) => {
    const command = toolName === "Bash" ? shellCommand(input) : null;
    return command === null ? null : shellGitHubUnread(command, written);
  },
  githubReadsOnly: (toolName, input) => {
    const command = toolName === "Bash" ? shellCommand(input) : null;
    return command !== null && shellGitHubReadsOnly(command);
  },
  contextAnswer: (context) => answer({ additionalContext: context }),
  denyAnswer: (reason) =>
    answer({
      permissionDecision: "deny",
      permissionDecisionReason: reason.slice(0, CODEX_CONTEXT_CHARACTER_LIMIT),
    }),
};
