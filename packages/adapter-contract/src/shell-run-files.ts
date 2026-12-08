// The files one shell command writes and the files it runs (ADR-0743, ADR-0761). A file the
// repository holds is repository code, which a denial does not read; a file the same command
// writes and then runs is the call's own code, hidden in a file: `printf '…' > x.sh && sh x.sh`,
// or `cp "$(which gh)" ./hh && ./hh pr review 1`.
import { basename } from "node:path";

import { ghWritesOperands } from "./shell-github.js";

/**
 * Programs whose operands are never files they write, so a word after one is not a file the
 * command may run later. Every other program's operands may be: `cp`, `ln`, `tee`, a compiler.
 */
const READ_ONLY = new Set(
  "echo printf which type whereis man grep egrep fgrep rg ag ack git test [ cat head tail wc ls stat file chmod chown diff cmp basename dirname realpath readlink cd pushd popd".split(
    " ",
  ),
);
/**
 * Programs that run the words after `--` as a command, as `lervo work wait --run -- <command>`
 * does: those words are the command it runs, read as their own statement, not files it writes.
 */
const RUNS_AFTER_DASHES = new Set(["lervo"]);
/** `gh`'s options whose value names a repository or a host, never a file it writes. */
const GH_NAMES = new Set(["-R", "--repo", "--hostname"]);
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
 * The operands a statement's program may write as files. None for a program in `READ_ONLY`, nor
 * for a `gh` command that writes no local file (`ghWritesOperands`): `gh pr checks 1 --repo
 * o/lervo` and `gh repo edit o/lervo` write no `lervo`. Before `--` for a program that runs the
 * words after it. Each other one otherwise, but for the repository or host a `gh` option names:
 * `gh release download -O ./lervo` may write one.
 */
function writtenOperands(words: readonly string[]): string[] {
  const program = words[0];
  if (program === undefined || READ_ONLY.has(program)) return [];
  if (program === "gh" && !ghWritesOperands(words)) return [];
  const dashes = RUNS_AFTER_DASHES.has(program) ? words.indexOf("--") : -1;
  const operands = words.slice(1, dashes === -1 ? undefined : dashes);
  return operands.filter(
    (word, at) =>
      !word.startsWith("-") && !(program === "gh" && GH_NAMES.has(operands[at - 1] ?? "")),
  );
}

/**
 * The files a statement writes: each file it redirects its output to, other than a descriptor or
 * a device, and each operand its program may write (`writtenOperands`).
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
  targets.push(...writtenOperands(words));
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

/** A file a command writes, with the statement, by index, that writes it. */
export type CommandWrite = NamedFile & { readonly statement: number };

/**
 * A file a command runs, with the statement that runs it and whether code in another language
 * written in the call ran before it and may have written it.
 */
export type CommandRun = RunFile & { readonly statement: number; readonly afterInline: boolean };

/**
 * The text of each file the command runs that the call wrote itself: one another statement
 * writes, or one it runs as a script or by path after code in another language ran that may have
 * written it. A program run by name is the call's when another statement wrote it as a path, as
 * into `~/bin`; a statement's own operands, such as `bash x.sh`'s script, are what it reads, not
 * what it wrote.
 */
export function callWrittenRuns(
  runs: readonly CommandRun[],
  writes: readonly CommandWrite[],
): string[] {
  return runs
    .filter(
      (run) =>
        (run.file && run.afterInline) ||
        writes.some(
          (write) =>
            write.name === run.name &&
            write.statement !== run.statement &&
            (run.file || write.path),
        ),
    )
    .map((run) => run.text);
}
