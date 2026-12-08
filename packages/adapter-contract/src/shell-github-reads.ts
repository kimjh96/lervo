// Whether a shell command only reads GitHub (ADR-0761): the after-the-fact audit of denied effects
// takes a review or comment URL a call printed as posted, and a call that only reads printed one it
// read. Nothing here runs `gh` or reads the network.
import { shellExecution } from "./shell-execution.js";
import { apiReads } from "./shell-github.js";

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
