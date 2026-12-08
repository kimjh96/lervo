// The command a statement runs once what only starts it is read past (ADR-0743): shell keywords
// and groups, `env`, `command`, `exec`, `xargs`, `timeout`, `sudo`, and the like, and a program
// written as a path, which runs as its file name. `/opt/homebrew/bin/gh pr review` and
// `env GH_HOST=x gh pr review` run `gh pr review`.
import { basename } from "node:path";

import { braceWords } from "./shell-path-words.js";
import { shellStatements } from "./shell-statements.js";

/** Words that open a compound command or negate one, before the command it runs. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/**
 * A wrapper's own options whose value is the next word, and how many words follow its options
 * before the command: `timeout` takes a duration there.
 */
type Wrapper = { takesValue: ReadonlySet<string>; operands?: number; assignments?: true };

const WRAPPERS: Readonly<Record<string, Wrapper>> = {
  env: { takesValue: new Set(["-u", "--unset", "-C", "--chdir"]), assignments: true },
  exec: { takesValue: new Set(["-a"]) },
  time: { takesValue: new Set() },
  nohup: { takesValue: new Set() },
  setsid: { takesValue: new Set() },
  builtin: { takesValue: new Set() },
  nice: { takesValue: new Set(["-n", "--adjustment"]) },
  stdbuf: { takesValue: new Set(["-i", "-o", "-e"]) },
  timeout: { takesValue: new Set(["-s", "--signal", "-k", "--kill-after"]), operands: 1 },
  sudo: {
    takesValue: new Set(["-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt"]),
    assignments: true,
  },
  doas: { takesValue: new Set(["-u", "-C"]) },
  // A multi-call binary runs the applet its first operand names.
  busybox: { takesValue: new Set() },
  toybox: { takesValue: new Set() },
  xargs: {
    takesValue: new Set([
      "-I",
      "-n",
      "--max-args",
      "-L",
      "--max-lines",
      "-P",
      "--max-procs",
      "-d",
      "--delimiter",
      "-E",
      "-s",
      "--max-chars",
      "-a",
      "--arg-file",
      "-J",
    ]),
  },
};

/**
 * The word that stands for what `xargs` reads from its input: text Lervo cannot see, so a program
 * or a `gh` command it fills is an expansion.
 */
export const XARGS_INPUT = "${xargs}";

/**
 * The string `xargs` replaces with each input item: `-I R`, `-IR`, `-J R`, `-i`, `-iR`, `--replace`,
 * or `--replace=R`, with `{}` where none is written; null when it appends the items instead.
 */
function xargsReplaces(words: readonly string[], end: number): string | null {
  let replaces: string | null = null;
  for (let at = 1; at < end; at += 1) {
    const word = words[at]!;
    const value = /^-[IJ]$/u.test(word)
      ? words[at + 1]
      : (/^-[IJi](.+)$/u.exec(word)?.[1] ??
        /^--replace=(.+)$/u.exec(word)?.[1] ??
        (word === "-i" || word === "--replace" ? "{}" : undefined));
    if (value !== undefined) replaces = value;
  }
  return replaces;
}

/** The command `xargs` runs, with its input put where it goes (`XARGS_INPUT`). */
function xargsCommand(words: readonly string[], command: readonly string[]): string[] {
  const replaces = xargsReplaces(words, words.length - command.length);
  if (replaces === null) return [...command, XARGS_INPUT];
  return command.map((word) => word.replaceAll(replaces, XARGS_INPUT));
}

/** `env -S`'s string, which `env` splits into words before the command. */
function envSplit(word: string, next: string | undefined): string | undefined {
  if (word === "-S" || word === "--split-string") return next;
  if (word.startsWith("--split-string=")) return word.slice("--split-string=".length);
  return /^-S(.+)$/u.exec(word)?.[1];
}

/**
 * The words after a wrapper's options, assignments, and operands: the command it runs. The
 * assignments it reads past go to `assignments`, as the command runs with them.
 */
function afterWrapper(program: string, words: readonly string[], assignments: string[]): string[] {
  const wrapper = WRAPPERS[program]!;
  let at = 1;
  const split: string[] = [];
  for (; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") {
      at += 1;
      break;
    }
    if (program === "env") {
      const text = envSplit(word, words[at + 1]);
      if (text !== undefined) {
        split.push(...shellStatements(text).flatMap((statement) => statement.words));
        if (word === "-S" || word === "--split-string") at += 1;
        continue;
      }
    }
    if (word === "-" && program === "env") continue;
    if (word.length > 1 && word.startsWith("-")) {
      if (wrapper.takesValue.has(word)) at += 1;
    } else if (wrapper.assignments === true && ASSIGNMENT.test(word)) assignments.push(word);
    else break;
  }
  const command = [...split, ...words.slice(at + (wrapper.operands ?? 0))];
  return program === "xargs" && command.length > 0 ? xargsCommand(words, command) : command;
}

/** `gh`'s options that take the next word, as `gh -R owner/repo pr view` writes one. */
const GH_TAKES_VALUE = new Set(["-R", "--repo", "--hostname"]);

/**
 * `gh`'s words with the options written before its command moved after it, where `gh` reads them
 * too: `gh -R o/r pr review 1` runs `gh pr review 1 -R o/r`.
 */
function ghOptionsLast(words: readonly string[]): string[] {
  const options: string[] = [];
  let at = 1;
  for (; at < words.length && words[at]!.startsWith("-") && words[at] !== "--"; at += 1) {
    options.push(words[at]!);
    if (GH_TAKES_VALUE.has(words[at]!) && at + 1 < words.length) options.push(words[(at += 1)]!);
  }
  return [words[0]!, ...words.slice(at), ...options];
}

/**
 * A statement's run: the words it runs, the assignments a wrapper or a keyword reads past, and
 * whether a wrapper it is read past runs it once for each batch of its input, as `xargs` does.
 */
type Run = { words: string[]; assignments: string[]; repeats: boolean };

function readRun(statement: readonly string[]): Run {
  let words = [...statement];
  const assignments: string[] = [];
  let repeats = false;
  for (let pass = 0; pass < 32 && words.length > 0; pass += 1) {
    const first = words[0]!;
    // A `(` or `{` that opens a group, as zsh's `{gh pr review 1}` does; `{gh,pr}` is braces,
    // which make the program of other words.
    if (/^[({]/u.test(first) && braceWords(first)[0] === first) {
      const rest = first.replace(/^[({]+/u, "");
      words = rest === "" ? words.slice(1) : [rest, ...words.slice(1)];
      continue;
    }
    if (KEYWORDS.has(first) || ASSIGNMENT.test(first)) {
      if (ASSIGNMENT.test(first)) assignments.push(first);
      words = words.slice(1);
      continue;
    }
    const program = first.includes("/") && !first.endsWith("/") ? basename(first) : first;
    if (program === "command") {
      let at = 1;
      while (at < words.length && words[at]!.startsWith("-")) at += 1;
      if (words.slice(1, at).some((option) => /^-[a-zA-Z]*[vV]/u.test(option)))
        return { words: [], assignments, repeats };
      words = words.slice(at);
      continue;
    }
    if (WRAPPERS[program] === undefined)
      return {
        words:
          program === "gh"
            ? ghOptionsLast([program, ...words.slice(1)])
            : [program, ...words.slice(1)],
        assignments,
        repeats,
      };
    if (program === "xargs") repeats = true;
    words = afterWrapper(program, words, assignments);
  }
  return { words, assignments, repeats };
}

/** Words that open a loop, whose body may run more than once: bash's and zsh's. */
const LOOPS = new Set(["for", "while", "until", "select", "repeat", "foreach"]);

/** Whether a statement opens a loop: its first word past keywords and groups is one that does. */
export function shellOpensLoop(statement: readonly string[]): boolean {
  for (const word of statement) {
    const bare = word.replace(/^[({]+/u, "");
    if (LOOPS.has(bare)) return true;
    if (bare !== "" && bare !== "time" && !KEYWORDS.has(bare)) return false;
  }
  return false;
}

/**
 * The words of the command a statement runs, its program by file name; empty when it runs none,
 * such as `command -v gh`, which only says where `gh` is. Leading assignments and redirections
 * are already gone (`shellCommandWords`).
 */
export function shellRunWords(statement: readonly string[]): string[] {
  return readRun(statement).words;
}

/**
 * The assignments the command a statement runs is given past its leading ones: those `env` or
 * `sudo` reads past, or an `env -S` string holds. `env GIT_EDITOR=x git commit` gives `git` its
 * editor.
 */
export function shellRunAssignments(statement: readonly string[]): string[] {
  return readRun(statement).assignments;
}

/**
 * Whether a wrapper the command a statement runs is read past may run it more than once: `xargs`
 * runs it once for each batch of its input.
 */
export function shellRunRepeats(statement: readonly string[]): boolean {
  return readRun(statement).repeats;
}
