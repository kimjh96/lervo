// Knowledge delivery for Codex (ADR-0687, delivery): which tool calls read, write, or run a
// consequential action, and how Codex's `PreToolUse` hook carries Lervo's answer. Codex sends shell commands as
// `Bash` and file edits as `apply_patch`, with the same output shape as Claude Code. The package
// exports this module alone as `./knowledge`, so the terminal hook runtime reads tool calls
// without loading the adapter. Codex runs a repository's hooks only in a path its owner trusted;
// Lervo never asks for that trust, so a session whose hook never runs stays
// `consequential_action_only` (Orin's condition 2).
import { isAbsolute, resolve } from "node:path";

import type {
  KnowledgeDeliveryReading,
  KnowledgeToolCall,
  KnowledgeTurnCall,
} from "@lervo/adapter-contract";
import { shellRecordsWork, shellStatementCalls } from "@lervo/adapter-contract/shell";

import { codexTurnToolResultReader } from "./transcript-tool-results.js";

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
 * The shell command of a `Bash` call: a string, or the words of an argument vector, each quoted.
 * Codex itself sends a command as `[<shell>, "-lc", <script>]`, so an argument vector of a shell
 * option ending in `c` and one script is that provider format, and the script is the command; the
 * hook does not follow what any other program runs (ADR-0808).
 */
function shellCommand(input: unknown): string | null {
  const command = (input ?? {}) as { command?: unknown };
  if (typeof command.command === "string") return command.command;
  if (!Array.isArray(command.command) || !command.command.every((word) => typeof word === "string"))
    return null;
  const words = command.command as string[];
  if (words.length === 3 && /^-[a-z]*c$/u.test(words[1]!)) return words[2]!;
  return words.map(quoted).join(" ");
}

/**
 * What a Codex tool call does for knowledge delivery: what a shell command's direct statements
 * read, run, and may write (ADR-0860), and the files a patch writes. What another program the
 * command runs does is not read (ADR-0808).
 */
export function codexKnowledgeToolCalls(
  toolName: string,
  input: unknown,
  workingDirectory: string,
): KnowledgeToolCall[] {
  if (toolName === "apply_patch") {
    const paths = patchedPaths(input, workingDirectory);
    return paths.length === 0 ? [] : [{ kind: "write", paths }];
  }
  if (toolName !== "Bash") return [];
  const command = shellCommand(input);
  if (command === null) return [];
  return shellStatementCalls(command, workingDirectory);
}

/** Whether a Codex shell command changes a Lervo work record (ADR-0928). */
function codexRecordsWork(toolName: string, input: unknown): boolean {
  const command = toolName === "Bash" ? shellCommand(input) : null;
  return command !== null && shellRecordsWork(command);
}

/**
 * Every absolute path a Codex tool call names (ADR-0743): the directory it runs in and the files a
 * patch writes. A shell command's text is not read for paths (ADR-0808).
 */
export function codexNamedPaths(
  toolName: string,
  input: unknown,
  workingDirectory: string,
): string[] {
  if (toolName === "apply_patch")
    return [...new Set([resolve(workingDirectory), ...patchedPaths(input, workingDirectory)])];
  return [resolve(workingDirectory)];
}

/**
 * A Codex tool call as the turn judgment reads it (ADR-0808): its name and its input as written, a
 * shell command whole. A patch keeps only its file headers, so the content it writes is never
 * read; it runs no action.
 */
export function codexTurnCall(toolName: string, input: unknown): KnowledgeTurnCall {
  if (toolName !== "apply_patch")
    return { text: `${toolName} ${JSON.stringify(input ?? {})}`, filesOnly: false };
  const headers = strings(input).flatMap((text) =>
    [...text.matchAll(PATCH_FILE)].map((match) => match[0]),
  );
  return { text: `apply_patch ${JSON.stringify(headers)}`, filesOnly: true };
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
  recordsWork: codexRecordsWork,
  turnCall: codexTurnCall,
  // Codex reads files only through shell commands, whose output Lervo does not read.
  textShown: () => false,
  namedPaths: codexNamedPaths,
  turnToolResultReader: codexTurnToolResultReader,
  contextAnswer: (context) => answer({ additionalContext: context }),
  denyAnswer: (reason) =>
    answer({
      permissionDecision: "deny",
      permissionDecisionReason: reason.slice(0, CODEX_CONTEXT_CHARACTER_LIMIT),
    }),
};
