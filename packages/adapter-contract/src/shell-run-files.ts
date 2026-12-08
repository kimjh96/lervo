// The files one shell command writes and the files it runs (ADR-0743, ADR-0761). A file the
// repository holds is repository code, which a denial does not read; a file the same command
// writes and then runs is the call's own code, hidden in a file: `printf '…' > x.sh && sh x.sh`,
// or `cp "$(which gh)" ./hh && ./hh pr review 1`. So is a file an earlier call of the same turn
// surely wrote: its text, where the call shows it, is read where a later call runs the file.
import { basename } from "node:path";

import { SHELLS } from "./shell-program-kinds.js";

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
  if (words[0] !== undefined && !READ_ONLY.has(words[0])) {
    const dashes = RUNS_AFTER_DASHES.has(words[0]) ? words.indexOf("--") : -1;
    const operands = words.slice(1, dashes === -1 ? undefined : dashes);
    targets.push(...operands.filter((word) => !word.startsWith("-")));
  }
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
 * what it wrote. Nor is a file a statement the running program runs itself writes, as the command
 * after `lervo … --` or `sh -c`'s script: it runs once that program has started, unless the
 * program may run again, in a loop's body or under `xargs`, `find -exec`, or `watch`, where a
 * later run may be the file an earlier one wrote, the statement's own `~/bin/cp` for the `cp` it
 * finds by name. `ends[i]` is the index past the last statement whose writes statement `i` does
 * not run: itself and, where it runs once, those its program runs; where it may run again, none.
 * A substitution the shell expands first is never among them.
 */
export function callWrittenRuns(
  runs: readonly CommandRun[],
  writes: readonly CommandWrite[],
  ends: readonly number[],
): string[] {
  const after = (write: CommandWrite, run: CommandRun) =>
    (run.file && write.statement === run.statement) ||
    (write.statement >= run.statement && write.statement < (ends[run.statement] ?? 0));
  return runs
    .filter(
      (run) =>
        (run.file && run.afterInline) ||
        writes.some(
          (write) => write.name === run.name && !after(write, run) && (run.file || write.path),
        ),
    )
    .map((run) => run.text);
}

/**
 * A file a call surely writes, with the text it writes when the call shows it, for a later call
 * that runs the file (ADR-0761); null when the call does not show it, as for a copy or a download.
 */
export type WrittenFile = NamedFile & { readonly content: string | null };

/** `word` as a file a call writes with `content`, or null for an empty word. */
export function writtenFile(word: string | undefined, content: string | null): WrittenFile | null {
  const named = namedFile(word);
  return named === null ? null : { ...named, content };
}

/** What runs a file: a shell reads it, it runs itself (`./x`), or another program runs it. */
export type RunHow = "shell" | "self" | "program";

/** The files an earlier call wrote that a run is: by name, as `callWrittenRuns` matches them. */
export function earlierWritesRun(run: RunFile, earlier: readonly WrittenFile[]): WrittenFile[] {
  return earlier.filter((write) => write.name === run.name && (run.file || write.path));
}

/**
 * Whether a shell reads `content` as `how` runs it. A file that runs itself is read by the
 * program its `#!` line names, through `env` too, and by a shell when it has no such line.
 */
export function readsAsShell(how: RunHow, content: string): boolean {
  if (how !== "self") return how === "shell";
  const line = /^#!\s*(\S+)(?:\s+(?:-S\s+)?(\S+))?/u.exec(content);
  if (line === null) return true;
  const program = fileName(line[1]!);
  return SHELLS.has(program === "env" ? fileName(line[2] ?? "") : program);
}

/** Programs that copy, move, or link a file to their last operand. */
const COPIES = new Set(["cp", "mv", "ln", "install", "rsync", "scp"]);
/** An option whose value names the file a program writes: `-o out`, `--output=out`, `-O out`. */
const OUTPUT = /^(?:-o|-O|--output|--output-document)(?:=(.*))?$|^-o(.+)$/u;

/**
 * The text a statement writes on its output: an `echo`'s or a `printf`'s words, with `\n` and
 * `\t` read as they write them, or what `tee`, `cat` with no file, or no program passes on from a
 * here-document or a here-string. Null where the statement does not show it: a `printf` format
 * it fills, a file `cat` reads, or input from a pipe.
 */
function outputText(words: readonly string[], input: readonly string[]): string | null {
  const [program, ...rest] = words;
  if (program === "echo" || program === "printf") {
    const text = program === "echo" && /^-[neE]+$/u.test(rest[0] ?? "") ? rest.slice(1) : rest;
    if (program === "printf" && (text[0] ?? "").replaceAll("%%", "").includes("%")) return null;
    return text.join(" ").replaceAll("\\n", "\n").replaceAll("\\t", "\t");
  }
  const passes =
    program === undefined || program === "tee" || (program === "cat" && rest.length === 0);
  return passes && input.length > 0 ? input.join("\n") : null;
}

/**
 * The files `sed -i` or `perl -i` edits in place: its operands other than its script, which is
 * the first operand unless an option gives it, as `sed -e …`, `sed -f …`, or `perl -pe …` do.
 */
function editedFiles(program: "sed" | "perl", words: readonly string[]): string[] {
  const script =
    program === "sed" ? /^-[a-zA-Z]*[ef]$|^--(?:expression|file)$/u : /^-[a-zA-Z]*[eE]$/u;
  const operands: string[] = [];
  let given = false;
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (script.test(word)) {
      given = true;
      at += 1;
    } else if (/^--?(?:expression|file)=/u.test(word)) given = true;
    else if (!word.startsWith("-")) operands.push(word);
  }
  return given ? operands : operands.slice(1);
}

/**
 * The files a statement surely writes, unlike `shellWrittenFiles`, which takes any operand as a
 * file it may write: a file it redirects its output to, other than a descriptor or a device, a
 * file `tee` writes, the target of a copy, a program's output option, and `sed -i`'s or
 * `perl -i`'s files. Running the same script twice is not running a file one of them wrote.
 */
export function shellDefiniteWrites(
  words: readonly string[],
  written: readonly string[],
  input: readonly string[],
): WrittenFile[] {
  const files: WrittenFile[] = [];
  const add = (target: string | undefined, content: string | null) => {
    const file = writtenFile(target, content);
    if (file !== null) files.push(file);
  };
  written.forEach((word, at) => {
    const redirect = WRITES.exec(word);
    if (redirect === null) return;
    const target = redirect[1] !== "" ? redirect[1]! : written[at + 1];
    if (target !== undefined && !target.startsWith("&") && !target.startsWith("/dev/"))
      add(target, outputText(words, input));
  });
  const program = words[0] ?? "";
  const operands = words.slice(1).filter((word) => !word.startsWith("-"));
  if (program === "tee") for (const file of operands) add(file, outputText(words, input));
  if (COPIES.has(program)) add(operands.at(-1), null);
  if (
    (program === "sed" || program === "perl") &&
    words.some((word) => /^-[a-zA-Z]*i|^--in-place/u.test(word))
  )
    for (const file of editedFiles(program, words)) add(file, null);
  if (!READ_ONLY.has(program))
    words.forEach((word, at) => {
      const option = OUTPUT.exec(word);
      if (option !== null) add(option[1] ?? option[2] ?? words[at + 1], null);
    });
  return files;
}
