// What a shell command runs, read through every way one command runs another (ADR-0743): the
// statements it runs, a shell's `-c` script, `eval`, a here-document or here-string fed to a
// shell, command substitutions, `find -exec`, and the command `watch` or `ssh` runs; and the text
// it runs that Lervo cannot read as statements, such as another language's code; and the code it
// runs that Lervo cannot see at all, such as code fed to a shell on a pipe or a program named by a
// variable. A rule that denies a call reads all three: a statement it can read is judged, text it
// cannot read is refused when it could be doing what the rule denies, and code it cannot see is
// refused. A script file, a Makefile, or a package script is repository code, not the call's.
import { basename } from "node:path";

import { shellCommandWords, shellStatements, type Words } from "./shell-statements.js";
import { shellSubstitutions } from "./shell-substitutions.js";
import { shellRunWords } from "./shell-wrappers.js";

/** How deep Lervo follows a script inside a script; text deeper than this is unread. */
const MAXIMUM_DEPTH = 4;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish"]);
/** Shell options whose value is the next word. */
const SHELL_TAKES_VALUE = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
/** Programs that run code in a language other than the shell's. */
const INTERPRETER =
  /^(?:python[\d.]*|pypy[\d.]*|node|nodejs|deno|bun|perl[\d.]*|ruby|php|osascript|pwsh|powershell|tsx|ts-node|lua|Rscript|awk|gawk|swift)$/u;
/** `curl` and `wget` options that send a body or a method other than `GET`. */
const SENDS =
  /^(?:-X|--request|-d|--data(?:-\w+)?|-F|--form(?:-string)?|--json|-T|--upload-file|--post-data|--post-file|--method|--body-data|--body-file)(?:=.*)?$|^-(?:X|d|F|T).+$/u;
/** `gh`'s own commands; another first word is an alias or an extension, which Lervo cannot read. */
const GH_COMMANDS = new Set(
  "agent-task alias api attestation auth browse cache co codespace completion config copilot ext extension extensions gist gpg-key help issue label org pr preview project release repo ruleset run search secret ssh-key status variable version workflow".split(
    " ",
  ),
);
/**
 * Words in another language's code that start a process, whose command Lervo cannot read from the
 * code: `node -e "execSync('g' + 'h pr review')"` runs `gh` without the word.
 */
const STARTS_PROCESS =
  /child_process|subprocess|popen|os\.system|\bsystem\s*\(|\bspawn|execSync|execFile|\bexec[lv]p?e?\s*\(|do shell script|Deno\.(?:run|Command)|Bun\.spawn|ProcessBuilder|Runtime\.getRuntime|Process\.run/u;
/** Programs that never run their operands, so a `gh` among them is only a word. */
const NEVER_RUNS = new Set(
  "echo printf which type whereis man grep egrep fgrep rg ag ack git lervo brew test [".split(" "),
);
/** Programs that run a command given as text Lervo does not follow. */
const RUNS_TEXT = new Set(
  "script su runuser tmux screen parallel expect sg flock chroot caffeinate unbuffer alias".split(
    " ",
  ),
);
/** `watch`'s and `ssh`'s options whose value is the next word, and the operands before the command. */
const TEXT_RUNNERS: Readonly<
  Record<string, { takesValue: ReadonlySet<string>; operands: number }>
> = {
  watch: { takesValue: new Set(["-n", "--interval", "-d", "--differences"]), operands: 0 },
  ssh: {
    takesValue: new Set(
      "-B -b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w".split(" "),
    ),
    operands: 1,
  },
};

/** A statement a command runs: the words it runs, program first, and its words as written. */
export interface ShellRunStatement {
  /** The words it runs once wrappers are read past, its program by file name; empty for none. */
  readonly words: readonly string[];
  /** Its words as written, quotes removed, with its assignments and redirections. */
  readonly written: readonly string[];
}

/** What a shell command runs, as far as Lervo can read it. */
export interface ShellExecution {
  /** Every statement it runs, the outer ones first, then those inside them. */
  readonly statements: readonly ShellRunStatement[];
  /**
   * Text it runs that Lervo cannot read as statements: another language's code with the words
   * that run it, a request `curl` or `wget` sends, a command run by a variable or by a program
   * that takes it as text, or the whole command where code reaches a program on its input.
   */
  readonly unread: readonly string[];
  /**
   * Code it runs that Lervo cannot see: code fed to a shell or another language on a pipe, a
   * program or a request target named by an expansion, and another language's code that starts a
   * process. Each is the whole command, or the words that run it.
   */
  readonly hidden: readonly string[];
}

type Reading = {
  statements: ShellRunStatement[];
  unread: string[];
  hidden: string[];
  command: string;
};

/** Whether `text` names GitHub: the word `gh`, as a word or a path's file name, or `github`. */
export function shellNamesGitHub(text: string): boolean {
  return /(?<![\w.-])gh(?![\w.-])|github/iu.test(text);
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/**
 * Whether a word hands a program `gh` to run: `gh` or a path to it, alone or as a variable's or an
 * option's value, as `make GH=gh` or `GH=gh make` does.
 */
function passesGh(word: string): boolean {
  return basename(word.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*|--?[A-Za-z][\w-]*)=/u, "")) === "gh";
}

/** The here-strings a statement feeds in: `<<<word` or `<<< word`. */
function hereStrings(written: readonly string[]): string[] {
  const texts: string[] = [];
  written.forEach((word, at) => {
    const operator = /^\d*<<<(.*)$/u.exec(word);
    const text = operator === null ? undefined : operator[1] !== "" ? operator[1] : written[at + 1];
    if (text !== undefined) texts.push(text);
  });
  return texts;
}

/** Whether a statement reads its standard input from a file: `< file`, not a here-document. */
function readsFile(written: readonly string[]): boolean {
  return written.some((word) => /^\d*<(?![<(&])/u.test(word));
}

/** The shell code a `git -c alias.<name>=!<code>` runs when the alias is its command. */
function gitAliasCode(words: readonly string[]): string[] {
  const codes: string[] = [];
  words.forEach((word, at) => {
    const value = word === "-c" ? words[at + 1] : /^-c(alias\..+)$/u.exec(word)?.[1];
    const code = value === undefined ? undefined : /^alias\.[^=]+=!(.*)$/su.exec(value)?.[1];
    if (code !== undefined) codes.push(code);
  });
  return codes;
}

/** The commands a `find` runs with `-exec`, `-execdir`, `-ok`, or `-okdir`, each to its `;` or `+`. */
function findCommands(words: readonly string[]): string[][] {
  const commands: string[][] = [];
  for (let at = 1; at < words.length; at += 1) {
    if (!/^-(?:exec|execdir|ok|okdir)$/u.test(words[at]!)) continue;
    const end = words.findIndex((word, index) => index > at && (word === ";" || word === "+"));
    commands.push(words.slice(at + 1, end === -1 ? words.length : end));
    at = end === -1 ? words.length : end;
  }
  return commands;
}

/** The command text `watch` or `ssh` runs: its words after its options and operands, joined. */
function textRun(words: readonly string[]): string | null {
  const runner = TEXT_RUNNERS[words[0]!];
  if (runner === undefined) return null;
  let at = 1;
  while (at < words.length && words[at]!.startsWith("-"))
    at += runner.takesValue.has(words[at]!) ? 2 : 1;
  return words.slice(at + runner.operands).join(" ");
}

/**
 * Where a shell's code comes from: its `-c` script, `file` when it runs a script file, which
 * Lervo does not read, or `input` when it reads its standard input.
 */
function shellCode(words: readonly string[]): { script: string } | "file" | "input" {
  let runsScript = false;
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") {
      const next = words[at + 1];
      return runsScript ? { script: next ?? "" } : next === undefined ? "input" : "file";
    }
    if (word === "-") return "input";
    if (word === "--command" || word === "-c") runsScript = true;
    else if (word.startsWith("--command=")) return { script: word.slice("--command=".length) };
    else if (SHELL_TAKES_VALUE.has(word)) at += 1;
    else if (/^[-+][A-Za-z]+$/u.test(word)) {
      if (word.startsWith("-") && word.includes("c")) runsScript = true;
      if (word.startsWith("-") && word.includes("s") && !runsScript) return "input";
    } else if (!word.startsWith("-")) return runsScript ? { script: word } : "file";
  }
  return "input";
}

function readText(text: string, depth: number, reading: Reading): void {
  if (depth > MAXIMUM_DEPTH) {
    // Lervo stops looking here, so the text is code it did not see.
    reading.hidden.push(text);
    return;
  }
  for (const statement of shellStatements(text)) readStatement(statement, depth, reading);
  for (const inner of shellSubstitutions(text)) readText(inner, depth + 1, reading);
}

function readStatement(statement: Words, depth: number, reading: Reading): void {
  const input = [...(statement.bodies ?? []), ...hereStrings(statement.words)];
  readWords(shellCommandWords(statement.words), statement.words, input, depth, reading);
}

function readWords(
  command: readonly string[],
  written: readonly string[],
  input: readonly string[],
  depth: number,
  reading: Reading,
): void {
  const words = shellRunWords(command);
  const program = words[0];
  // A statement of assignments alone runs nothing but is kept: `D=~/orca` names a path.
  reading.statements.push({ words, written });
  if (program === undefined) return;
  // A program named by a variable or a substitution: what runs depends on text set elsewhere in
  // the command, or outside it, so the whole command is what Lervo cannot read.
  if (/[$`]/u.test(program)) reading.hidden.push(reading.command);
  else if (SHELLS.has(program)) {
    const code = shellCode(words);
    if (typeof code === "object") readText(code.script, depth + 1, reading);
    else if (code === "input")
      if (input.length > 0) for (const text of input) readText(text, depth + 1, reading);
      // `sh < file` runs a script file, as `sh file` does; code on a pipe is nowhere to read.
      else if (!readsFile(written)) reading.hidden.push(reading.command);
  } else if (program === "git")
    for (const code of gitAliasCode(words)) readText(code, depth + 1, reading);
  else if (program === "eval") readText(words.slice(1).join(" "), depth + 1, reading);
  else if (program === "find")
    for (const run of findCommands(words)) readWords(run, run, [], depth + 1, reading);
  else if (TEXT_RUNNERS[program] !== undefined) readText(textRun(words)!, depth + 1, reading);
  else if (INTERPRETER.test(program)) {
    // Code given as an operand or a here-document is in the statement; code on standard input
    // from a pipe is nowhere Lervo can read it.
    const code = [...words, ...input].join("\n");
    if (
      input.length === 0 &&
      !readsFile(written) &&
      words.slice(1).every((word) => word.startsWith("-"))
    )
      reading.hidden.push(reading.command);
    else if (STARTS_PROCESS.test(code)) reading.hidden.push(code);
    else reading.unread.push(code);
  } else if ((program === "curl" || program === "wget") && words.some((word) => SENDS.test(word)))
    // With no URL written out, a target set by an expansion could be anywhere, GitHub included.
    (!words.some((word) => /^https?:\/\/[^$`]*$/u.test(word)) &&
    words.some((word) => /[$`]/u.test(word))
      ? reading.hidden
      : reading.unread
    ).push(words.join(" "));
  else if (program === "gh" && /^[a-z]/u.test(words[1] ?? "") && !GH_COMMANDS.has(words[1]!))
    reading.unread.push(words.join(" "));
  else if (
    (RUNS_TEXT.has(program) && words.slice(1).some(shellNamesGitHub)) ||
    (!NEVER_RUNS.has(program) &&
      [...words.slice(1), ...written.filter((word) => ASSIGNMENT.test(word))].some(passesGh))
  )
    reading.unread.push(written.join(" "));
}

/** What `command` runs, as far as Lervo can read it. */
export function shellExecution(command: string): ShellExecution {
  const reading: Reading = { statements: [], unread: [], hidden: [], command };
  readText(command, 0, reading);
  return reading;
}

/**
 * The first code `command` runs that Lervo cannot see, else the first text it cannot read as
 * statements that names GitHub, or null: a rule that denies a GitHub effect cannot tell such a
 * command stays clear of it.
 */
export function shellGitHubUnread(command: string): string | null {
  const { hidden, unread } = shellExecution(command);
  return hidden[0] ?? unread.find(shellNamesGitHub) ?? null;
}
