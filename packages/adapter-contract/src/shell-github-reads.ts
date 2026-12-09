// What a shell command does on GitHub as far as its reading shows (ADR-0761): whether it only
// reads GitHub, since the after-the-fact audit of denied effects takes a review or comment URL a
// call printed as posted unless the call only read, and the code it runs that Lervo cannot see or
// read and that may reach GitHub, which a GitHub denial refuses. Nothing here runs `gh` or reads
// the network.
import { shellExecution } from "./shell-execution.js";
import { apiReads } from "./shell-github.js";
import type { WrittenFile } from "./shell-run-files.js";

/** `gh` commands that only read, by command, with the subcommands that do; none posts or edits. */
const GH_READS = new Map<string, ReadonlySet<string> | "any">([
  ["pr", new Set(["view", "list", "diff", "checks", "status"])],
  ["issue", new Set(["view", "list", "status"])],
  ["run", new Set(["view", "list"])],
  ["repo", new Set(["view", "list"])],
  ["release", new Set(["view", "list"])],
  ["workflow", new Set(["view", "list"])],
  ["search", "any"],
  ["status", "any"],
]);

/**
 * Programs a read's output may go through: each only filters text, and none runs a program or
 * reaches the network. `sed`, `awk`, and `sort` are not here: each can run a program.
 */
const FILTERS = new Set(["jq", "head", "tail", "grep", "wc", "uniq"]);

/** Whether one statement's words, program first, are a `gh` read. */
function ghReads(words: readonly string[]): boolean {
  if (words[0] !== "gh") return false;
  if (words[1] === "api") return apiReads(words);
  const reads = GH_READS.get(words[1] ?? "");
  return reads === "any" || reads?.has(words[2] ?? "") === true;
}

/**
 * Whether every statement `command` runs is a `gh` read, or a filter of one's output, and Lervo
 * reads all of it: no code it cannot see, and no text it cannot read as statements.
 */
export function shellGitHubReadsOnly(command: string): boolean {
  const { statements, unread, hidden } = shellExecution(command);
  return (
    unread.length === 0 &&
    hidden.length === 0 &&
    statements.some(({ words }) => ghReads(words)) &&
    statements.every(({ words }) => ghReads(words) || FILTERS.has(words[0] ?? ""))
  );
}

/** Whether `text` names GitHub: the word `gh`, as a word or a path's file name, or `github`. */
export function shellNamesGitHub(text: string): boolean {
  return /(?<![\w.-])gh(?![\w.-])|github/iu.test(text);
}

/**
 * The first code `command` runs that Lervo cannot see, else the first text it cannot read as
 * statements that names GitHub, or null: a rule that denies a GitHub effect cannot tell such a
 * command stays clear of it. `earlier` are the files earlier calls wrote (`shellExecution`).
 */
export function shellGitHubUnread(
  command: string,
  earlier: readonly WrittenFile[] = [],
): string | null {
  const { hidden, unread } = shellExecution(command, earlier);
  return hidden[0] ?? unread.find(shellNamesGitHub) ?? null;
}
