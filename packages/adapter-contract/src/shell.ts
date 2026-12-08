// The light entry the terminal hook runtime and the adapters' knowledge readings load: shell
// statement parsing alone, without the rest of the adapter contract.
export { shellCommandWords, shellStatements, type Words } from "./shell-statements.js";
export { shellConsequentialActions } from "./shell-actions.js";
export {
  shellExecution,
  shellGitHubUnread,
  shellNamesGitHub,
  type ShellExecution,
  type ShellRunStatement,
} from "./shell-execution.js";
export { shellGitHubReadsOnly } from "./shell-github-reads.js";
export { namedPath, shellNamedPaths } from "./shell-named-paths.js";
export { braceWords } from "./shell-path-words.js";
