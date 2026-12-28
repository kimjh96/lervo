// What a shell command's own statements do for knowledge delivery, the same for every provider
// whose session runs POSIX shell commands (ADR-0743, ADR-0860): the directory each `cd` moves to,
// the consequential actions each runs, the files each plain read names, and, for every other
// statement, the repository paths its words name as paths it may write.
import { resolve } from "node:path";

import type { KnowledgeToolCall } from "./knowledge-delivery-reading.js";
import { shellActionDirectory, shellConsequentialActions } from "./shell-actions.js";
import { shellPath } from "./shell-path.js";
import {
  shellCommandWords,
  shellOutputFiles,
  shellStatements,
  type Words,
} from "./shell-statements.js";
import { subshellDirectories } from "./subshell-directories.js";

/** Shell commands that read every operand. */
const READS_OPERANDS = new Set(["cat", "head", "tail", "less", "more", "wc", "nl", "ls", "find"]);
/** Shell commands whose first operand is a pattern or script, and the rest are paths. */
const READS_AFTER_PATTERN = new Set(["grep", "rg", "egrep", "sed", "awk"]);
/**
 * What separates the names in a word or a body that another program reads: shell and code
 * punctuation, such as the quotes and parentheses of `open('docs/a.md', 'w')`.
 */
const NAME_SEPARATORS = /[\s'"`=(),;:|&<>{}[\]]+/u;
/** A name the shell or the program may make other than it is written: a variable, home, a glob. */
const UNRESOLVED_NAME = /[$`*?]|^~/u;

/** A word that opens a here-document, `<<` or `<<-` with its delimiter or alone before it. */
const HERE_DOCUMENT = /^\d*<<(?!<)/u;
/** A here-document operator whose delimiter is the next word. */
const HERE_DOCUMENT_ALONE = /^\d*<<-?$/u;

/**
 * Whether a `sed` word asks it to edit its files in place: a short option cluster holding `i`
 * (GNU) or `I` (BSD), or `--in-place` with or without its suffix, or a prefix of it, which GNU
 * `getopt_long` accepts as the whole option.
 */
function sedEditsInPlace(word: string): boolean {
  if (/^-[a-zA-Z]*[iI]/u.test(word)) return true;
  const long = /^--([^=]+)/u.exec(word)?.[1];
  return long !== undefined && "in-place".startsWith(long);
}

/** Whether `command` is one Lervo reads as a plain read, and the paths it names when it is. */
function readPaths(words: readonly string[], directory: string): string[] | null {
  const [command, ...rest] = words;
  if (command === undefined) return null;
  if (command === "sed" && rest.some(sedEditsInPlace)) return null;
  const operands = rest.filter((word) => word !== "" && !word.startsWith("-"));
  const paths = READS_OPERANDS.has(command)
    ? operands
    : READS_AFTER_PATTERN.has(command)
      ? operands.slice(rest.some((word) => word === "-e" || word === "-f") ? 0 : 1)
      : null;
  if (paths === null) return null;
  return paths
    .map((path) => shellPath(path, directory))
    .filter((path): path is string => path !== null);
}

/**
 * Every path a statement's words and here-document bodies name, from `directory`: each name
 * between separators that is no option, in a word or body the shell passes as written. A word or
 * body the shell expands, and a name holding a variable, `~`, or a glob, names nothing.
 */
function namedPaths(statement: Words, directory: string): string[] {
  const texts: string[] = [];
  statement.words.forEach((word, at) => {
    // A here-document's delimiter, as `<<EOF` or `<< 'EOF'`, ends its body and names no file.
    const delimiter =
      HERE_DOCUMENT.test(word) || HERE_DOCUMENT_ALONE.test(statement.words[at - 1] ?? "");
    if (!delimiter && statement.expanded[at] !== true) texts.push(word);
  });
  texts.push(
    ...(statement.bodies ?? []).filter((_, at) => statement.expandedBodies?.[at] !== true),
  );
  const paths: string[] = [];
  for (const text of texts)
    for (const name of text.split(NAME_SEPARATORS))
      if (name !== "" && !name.startsWith("-") && !UNRESOLVED_NAME.test(name))
        paths.push(resolve(directory, name));
  return paths;
}

/**
 * What one shell command does, in its direct statements, in order: their consequential actions
 * and plain reads, then one possible write for every statement Lervo does not read as a `cd`, an
 * action, or a plain read (ADR-0860). Such a statement runs a program whose writes Lervo does not
 * model, such as `python3 -c`, `prettier --write`, or `git apply`, so it may write any path; the
 * write names the paths its words name, and with none it still selects the rules for every edit.
 * A statement whose output is redirected to a file plainly writes that file, whatever its command
 * reads (ADR-0886).
 * What another program the command runs does is not read (ADR-0808).
 */
export function shellStatementCalls(
  command: string,
  workingDirectory: string,
): KnowledgeToolCall[] {
  const calls: KnowledgeToolCall[] = [];
  const possible = new Set<string>();
  const ranIn = new Set<string>();
  const written = new Set<string>();
  let unread = false;
  const readStatement = (statement: Words, words: readonly string[], directory: string) => {
    const actions = shellConsequentialActions(words);
    if (actions.length > 0) {
      const runsIn = shellActionDirectory(words, directory);
      const elsewhere = runsIn === null || runsIn === workingDirectory ? {} : { directory: runsIn };
      calls.push(...actions.map((action) => ({ ...action, ...elsewhere })));
      return;
    }
    const reads = readPaths(words, directory);
    if (reads !== null) {
      if (reads.length > 0) calls.push({ kind: "read", paths: reads });
      return;
    }
    unread = true;
    const runsIn = shellActionDirectory(words, directory);
    if (runsIn !== null && runsIn !== workingDirectory) ranIn.add(runsIn);
    const named = namedPaths(statement, directory);
    // A statement that names nothing may still write where a `cd` took it.
    if (named.length === 0 && directory !== workingDirectory) named.push(directory);
    for (const path of named) possible.add(path);
  };
  const directories = subshellDirectories(workingDirectory);
  for (const statement of shellStatements(command)) {
    directories.enter(statement);
    for (const { file, at } of shellOutputFiles(statement.words)) {
      const path = UNRESOLVED_NAME.test(file)
        ? null
        : shellPath(file, directories.ofWord(statement, at));
      // A file whose name only the shell knows may be any file.
      if (path === null) unread = true;
      else written.add(path);
    }
    const directory = directories.current();
    const words = shellCommandWords(statement.words);
    if (words[0] === "cd" && words[1] !== undefined)
      directories.move(shellPath(words[1], directory) ?? directory);
    else if (words.length > 0) readStatement(statement, words, directory);
    directories.leave(statement);
  }
  const elsewhere = ranIn.size === 0 ? {} : { directories: [...ranIn] };
  if (unread) calls.push({ kind: "write", paths: [...possible], possible: true, ...elsewhere });
  if (written.size > 0) calls.push({ kind: "write", paths: [...written] });
  return calls;
}
