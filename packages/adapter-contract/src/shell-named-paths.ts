// Where a tool call reaches, for a rule that keeps agents out of a directory (ADR-0743, `7f11`):
// the directory each shell statement runs in and every absolute or home path its words name.
// Unlike knowledge delivery's reads and writes, a path here need not be inside the checkout, and
// `~` and `$HOME` are expanded, since a rule about a directory outside it is written that way.
import { isAbsolute, resolve } from "node:path";

import { shellCommandWords } from "./shell-actions.js";
import { shellStatements } from "./shell-statements.js";

const HOME = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u;

/**
 * The absolute path `word` names: an absolute path, or one under the home directory written as
 * `~`, `$HOME`, or `${HOME}`. A relative word, or one with another expansion, names none here; the
 * statement's own directory covers a relative path.
 */
export function namedPath(word: string, home: string): string | null {
  const value = /^--?[A-Za-z][\w-]*=(.+)$/u.exec(word)?.[1] ?? word;
  const expanded = HOME.test(value) ? `${home}${value.replace(HOME, "")}` : value;
  if (!isAbsolute(expanded) || /[`$]/u.test(expanded)) return null;
  return resolve(expanded);
}

/**
 * The absolute paths a shell command reaches: the directory each statement runs in, after any
 * `cd` before it, and each absolute or home path its words name, in order without repeats.
 */
export function shellNamedPaths(command: string, workingDirectory: string, home: string): string[] {
  const paths = new Set<string>();
  let directory = resolve(workingDirectory);
  for (const statement of shellStatements(command)) {
    const words = shellCommandWords(statement.words);
    if (words[0] === "cd" && words[1] !== undefined) {
      const target = namedPath(words[1], home);
      directory = target ?? (/[`$~]/u.test(words[1]) ? directory : resolve(directory, words[1]));
    }
    paths.add(directory);
    for (const word of statement.words) {
      const path = namedPath(word, home);
      if (path !== null) paths.add(path);
    }
  }
  if (paths.size === 0) paths.add(directory);
  return [...paths];
}
