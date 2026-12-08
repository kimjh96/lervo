// The Git command a spawned process runs, as a code name for process-cost reports: never a path,
// an argument value, or output.
import { basename } from "node:path";

const OTHER = "other";

/** Git's global options that consume the next argument as their value. */
const GLOBAL_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--shallow-file",
  "--attr-source",
]);
/**
 * Git commands Lervo runs. Any other name, such as an alias or a value read where a command was
 * expected, counts as `other`, so no argument value can reach a report.
 */
const GIT_SUBCOMMANDS = new Set([
  "add",
  "apply",
  "archive",
  "branch",
  "bundle",
  "cat-file",
  "check-attr",
  "check-ignore",
  "checkout",
  "checkout-index",
  "cherry",
  "cherry-pick",
  "clean",
  "clone",
  "commit",
  "commit-tree",
  "config",
  "describe",
  "diff",
  "diff-index",
  "diff-tree",
  "fetch",
  "for-each-ref",
  "grep",
  "hash-object",
  "init",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "merge",
  "merge-base",
  "merge-tree",
  "mv",
  "notes",
  "patch-id",
  "prune",
  "pull",
  "push",
  "read-tree",
  "remote",
  "replace",
  "reset",
  "restore",
  "rev-list",
  "rev-parse",
  "revert",
  "rm",
  "shortlog",
  "show",
  "show-ref",
  "stash",
  "status",
  "switch",
  "symbolic-ref",
  "tag",
  "update-index",
  "update-ref",
  "var",
  "version",
  "worktree",
  "write-tree",
]);

/** The Git command after global options when it is one Lervo runs; otherwise `other`. */
export function gitSubcommand(args: readonly string[]): string {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return GIT_SUBCOMMANDS.has(arg) ? arg : OTHER;
  }
  return OTHER;
}

/** Whether `file` runs Git, by its executable's name. */
export function isGit(file: string | undefined): boolean {
  return file !== undefined && /^git(?:\.exe)?$/iu.test(basename(file));
}
