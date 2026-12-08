// Where a tool call reaches, for a rule that keeps agents out of a directory (ADR-0743, `7f11`):
// the directory each statement the command runs runs in, and every path its words name, written
// absolute, from `~` or `$HOME`, relative to that directory, or as a variable's assigned value,
// in every statement Lervo can read (`shellExecution`), and every path written in the text it
// cannot. Unlike knowledge delivery's reads and writes, a path here need not be inside the
// checkout, and `~` and `$HOME` are expanded, since a rule about a directory outside it is
// written that way. A word that is not a path reads as one too: only a rule's directory reads
// these, so one too many refuses at most a call that names a file of that directory's name. A
// word is expanded first (`shellPathWords`), so a path may be a glob pattern: `o*/x`, or `*/x`
// for `$X/x` when `X` is set outside the command.
import { isAbsolute, resolve } from "node:path";

import { shellExecution } from "./shell-execution.js";
import { shellPathValue, shellPathWords } from "./shell-path-words.js";

const HOME = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u;

/**
 * The absolute path `word` names: an absolute path, or one under the home directory written as
 * `~`, `$HOME`, or `${HOME}`, alone or as an option's `--name=` value. A relative word, or one
 * with another expansion, names none here.
 */
export function namedPath(word: string, home: string): string | null {
  const value = /^--?[A-Za-z][\w-]*=(.+)$/u.exec(word)?.[1] ?? word;
  const expanded = HOME.test(value) ? `${home}${value.replace(HOME, "")}` : value;
  if (!isAbsolute(expanded) || /[`$]/u.test(expanded)) return null;
  return resolve(expanded);
}

/** A word read as a path from `directory`, or null for an option or one with another expansion. */
function reachedPath(word: string, directory: string, home: string): string | null {
  const named = namedPath(word, home);
  if (named !== null) return named;
  if (word === "" || /^[-~]|[`$]/u.test(word)) return null;
  return resolve(directory, word);
}

/** A path written in text Lervo cannot read as statements, such as `open("../orca/x")`. */
const PATH_IN_TEXT = /(?:~|\$HOME|\$\{HOME\}|\.\.?)?\/[^\s'"`;|&()<>,]*/gu;
/** A written word that assigns a variable, alone or as `export D=~/orca` writes one. */
const ASSIGNED = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/su;

/**
 * The absolute paths a shell command reaches, in order without repeats: the directory each
 * statement runs in, after any `cd` before it (`cd` alone goes home), and each path its words
 * name; then each path written in the text it runs that Lervo cannot read.
 */
export function shellNamedPaths(command: string, workingDirectory: string, home: string): string[] {
  const paths = new Set<string>();
  let directory = resolve(workingDirectory);
  const variables = new Map<string, string>();
  const add = (word: string) => {
    for (const expanded of shellPathWords(word, directory, variables)) {
      const path = reachedPath(expanded, directory, home);
      if (path !== null) paths.add(path);
    }
  };
  const { statements, unread } = shellExecution(command);
  for (const { words, written } of statements) {
    const changes = words[0] === "cd" || words[0] === "pushd";
    if (changes) {
      const target = words.slice(1).find((word) => !word.startsWith("-"));
      // A target set outside the command leaves the directory as it was: it could be anywhere.
      if (target === undefined) directory = words[0] === "cd" ? resolve(home) : directory;
      else
        directory =
          reachedPath(shellPathValue(target, directory, variables), directory, home) ?? directory;
    }
    paths.add(directory);
    if (!changes) for (const word of words.slice(1)) add(word);
    for (const word of written) {
      const assignment = ASSIGNED.exec(word);
      if (assignment !== null) {
        // `D=~/orca` names a path, and `$D` names it again later in the command.
        if (assignment[2] !== "") add(assignment[2]!);
        variables.set(assignment[1]!, shellPathValue(assignment[2]!, directory, variables));
      }
      // A redirection's file, such as `> ../orca/x`, is written but not among the run words.
      else if (/[/~]|\$\{?HOME/u.test(word)) add(word.replace(/^\d*[<>&|]+/u, ""));
    }
  }
  for (const text of unread) for (const [word] of text.matchAll(PATH_IN_TEXT)) add(word);
  if (paths.size === 0) paths.add(directory);
  return [...paths];
}
