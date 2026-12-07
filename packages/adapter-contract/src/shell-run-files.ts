// The files one shell command writes and the files it runs (ADR-0743, ADR-0761). A file the
// repository holds is repository code, which a denial does not read; a file the same command
// writes and then runs is the call's own code, hidden in a file: `printf '…' > x.sh && sh x.sh`,
// or `cp "$(which gh)" ./hh && ./hh pr review 1`.
import { basename } from "node:path";

/**
 * Programs whose operands are never files they write, so a word after one is not a file the
 * command may run later. Every other program's operands may be: `cp`, `ln`, `tee`, a compiler.
 */
const READ_ONLY = new Set(
  "echo printf which type whereis man grep egrep fgrep rg ag ack git test [ cat head tail wc ls stat file chmod chown diff cmp basename dirname realpath readlink cd pushd popd".split(
    " ",
  ),
);
/** A redirection that writes a file: `>`, `>>`, `>|`, `&>`, or `&>>`, with an optional descriptor. */
const WRITES = /^\d*(?:&>>|&>|>>|>\||>)(.*)$/u;

/** A path's file name, as a later statement may run it by name or by path. */
function fileName(word: string): string {
  return basename(word.replace(/\/+$/u, ""));
}

/** A file a statement writes or runs, by file name, and whether it was written as a path. */
export type NamedFile = { readonly name: string; readonly path: boolean };

/** `word` as the file it names, or null for an empty word. */
function namedFile(word: string | undefined): NamedFile | null {
  if (word === undefined || word === "") return null;
  return { name: fileName(word), path: word.includes("/") };
}

/**
 * The files a statement writes: each file it redirects its output to, other than a descriptor or
 * a device, and each operand of a program not in `READ_ONLY`.
 */
export function shellWrittenFiles(
  words: readonly string[],
  written: readonly string[],
): NamedFile[] {
  const targets: (string | undefined)[] = [];
  written.forEach((word, at) => {
    const redirect = WRITES.exec(word);
    if (redirect === null) return;
    const target = redirect[1] !== "" ? redirect[1]! : written[at + 1];
    if (target !== undefined && !target.startsWith("&") && !target.startsWith("/dev/"))
      targets.push(target);
  });
  if (words[0] !== undefined && !READ_ONLY.has(words[0]))
    targets.push(...words.slice(1).filter((word) => !word.startsWith("-")));
  return targets.flatMap((target) => namedFile(target) ?? []);
}

/**
 * A file a statement runs: a script, or a program written as a path, is a `file`; a program run
 * by name is found on the search path. `text` is the statement, as a refusal names it.
 */
export type RunFile = { readonly name: string; readonly file: boolean; readonly text: string };

/** `word` as a file a statement runs, a `script` or a program, or null for an empty word. */
export function runFile(word: string | undefined, script: boolean, text: string): RunFile | null {
  const named = namedFile(word);
  return named === null ? null : { name: named.name, file: script || named.path, text };
}

/** The file a statement feeds a program on its standard input: `< file`. */
export function inputFile(written: readonly string[]): string | undefined {
  for (let at = 0; at < written.length; at += 1) {
    const redirect = /^\d*<(?![<(&])(.*)$/u.exec(written[at]!);
    if (redirect !== null) return redirect[1] !== "" ? redirect[1] : written[at + 1];
  }
  return undefined;
}
