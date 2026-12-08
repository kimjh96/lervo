// Whether a shell command only reads GitHub (ADR-0761): the after-the-fact audit of denied effects
// takes a review or comment URL a call printed as posted, and a call that only reads printed one it
// read. Nothing here runs `gh` or reads the network.
import { shellExecution } from "./shell-execution.js";
import { ghReads } from "./shell-github.js";

/**
 * Programs a read's output may go through: each only filters text, and none runs a program or
 * reaches the network. `sed`, `awk`, and `sort` are not here: each can run a program.
 */
const FILTERS = new Set(["jq", "head", "tail", "grep", "wc", "uniq"]);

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
