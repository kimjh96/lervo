// What a shell command runs, read through every way one command runs another (ADR-0743): the
// statements it runs, a shell's `-c` script, `eval`, a here-document or here-string fed to a
// shell, command substitutions, `find -exec`, and the command `watch` or `ssh` runs; and the text
// it runs that Lervo cannot read as statements, such as another language's code; and the code it
// runs that Lervo cannot see at all, such as code fed to a shell on a pipe or a program named by a
// variable. A rule that denies a call reads all three: a statement it can read is judged, text it
// cannot read is refused when it could be doing what the rule denies, and code it cannot see is
// refused. A script file, a Makefile, or a package script is repository code, not the call's,
// unless the same call writes the file and runs it (ADR-0761). What a program runs through an
// option or a fixed file is in `shell-program-code.ts`; what a variable it is given runs is in
// `shell-assignments.ts`.
import {
  ASSIGNMENT,
  EXPANSION,
  NAMES_GH,
  shellAssignmentCode,
  type AssignmentCode,
} from "./shell-assignments.js";
import {
  findCommands,
  hereStrings,
  interpreterCode,
  queuedCode,
  shellCode,
  textRun,
} from "./shell-code-sources.js";
import { apiTargetUnseen } from "./shell-github.js";
import { gitExtCommand } from "./shell-git-code.js";
import { programCode, type ProgramCode } from "./shell-program-code.js";
import {
  inputFile,
  runFile,
  shellWrittenFiles,
  type NamedFile,
  type RunFile,
} from "./shell-run-files.js";
import { shellCommandWords, shellStatements, type Words } from "./shell-statements.js";
import { shellSubstitutions } from "./shell-substitutions.js";
import { shellRunWords, XARGS_INPUT } from "./shell-wrappers.js";

/** How deep Lervo follows a script inside a script; text deeper than this is unread. */
const MAXIMUM_DEPTH = 4;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish"]);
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
 * code: `node -e "execSync('g' + 'h pr review')"` runs `gh` without the word, and Perl's and
 * Ruby's `system q{g}.q{h}`, `exec "…"`, and `qx{…}` need no parentheses.
 */
const STARTS_PROCESS =
  /child_process|subprocess|popen|os\.system|\bsystem\s*\(|\bspawn|execSync|execFile|\bexec[lv]p?e?\s*\(|\b(?:system|exec)\s+(?:q[qw]?\s*[^\w\s]|["'$@])|\bqx\s*[^\w\s]|do shell script|Deno\.(?:run|Command)|Bun\.spawn|ProcessBuilder|Runtime\.getRuntime|Process\.run/u;
/**
 * Programs whose operands are never commands, so a `gh` among them is only a word. A program not
 * here and not read above may run them: `vim -c '!gh …'`, `tmux new 'gh …'`,
 * `sqlite3 db '.shell gh …'`, or a tool that takes `--runner=gh`. What one of these runs through
 * an option, a subcommand, a variable, or a fixed file is read all the same: `git rebase -x`,
 * `man -P`, `GIT_EDITOR=…`, a git hook (`programCode`, `shellAssignmentCode`).
 */
const NEVER_RUNS = new Set(
  "echo printf which type whereis man grep egrep fgrep rg ag ack git lervo brew test [ cat head tail wc ls jq cut tr uniq diff cmp mkdir rmdir rm cp mv ln touch chmod chown stat file basename dirname realpath readlink tee true false cd pushd popd pwd export unset read sleep date shasum gzip gunzip".split(
    " ",
  ),
);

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
  /** The files the command writes, each with the statement, by index, that writes it. */
  writes: (NamedFile & { statement: number })[];
  /**
   * The files it runs, judged once every write is known, each with its statement and whether code
   * in another language written in the call ran before it and may have written it.
   */
  runs: (RunFile & { statement: number; afterInline: boolean })[];
  /** Whether it has run code written in the call in another language so far. */
  inline: boolean;
};

/** Whether `text` names GitHub: the word `gh`, as a word or a path's file name, or `github`. */
export function shellNamesGitHub(text: string): boolean {
  return /(?<![\w.-])gh(?![\w.-])|github/iu.test(text);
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

/** Notes a file the command runs, a script or a program, to be judged against what it writes. */
function addRun(
  reading: Reading,
  word: string | undefined,
  script: boolean,
  text: readonly string[],
): void {
  const run = runFile(word, script, text.join(" "));
  const statement = reading.statements.length - 1;
  if (run !== null) reading.runs.push({ ...run, statement, afterInline: reading.inline });
}

/**
 * Code a program takes from its standard input: a here-document or here-string is read as shell
 * code, a file fed in with `<` is a file it runs, and code on a pipe is nowhere Lervo can read it.
 */
function readInput(
  input: readonly string[],
  written: readonly string[],
  depth: number,
  reading: Reading,
): void {
  if (input.length > 0) for (const text of input) readText(text, depth + 1, reading);
  else {
    const file = inputFile(written);
    if (file === undefined) reading.hidden.push(reading.command);
    else addRun(reading, file, true, written);
  }
}

/** Another language's code a statement runs, read as text, or hidden where Lervo cannot see it. */
function readInterpreter(
  words: readonly string[],
  written: readonly string[],
  input: readonly string[],
  reading: Reading,
): void {
  const options = interpreterCode(words);
  const operand = words.slice(1).findIndex((word) => !word.startsWith("-"));
  const inline =
    input.length > 0 || options.inline || (/awk$/u.test(words[0]!) && !words.includes("-f"));
  if (inline) reading.inline = true;
  else if (operand !== -1) addRun(reading, words[operand + 1], true, words);
  // Code on standard input from a pipe is nowhere Lervo can read it.
  if (input.length === 0 && inputFile(written) === undefined && operand === -1)
    reading.hidden.push(reading.command);
  else readCode([...words, ...options.decoded, ...input].join("\n"), reading);
}

/**
 * The options a variable gives every run of an interpreter, `NODE_OPTIONS`' or `PERL5OPT`'s, read
 * as the same options on its command line are: the program they are set for may run it.
 */
function readInterpreterOptions(words: readonly string[], reading: Reading): void {
  const options = interpreterCode(words);
  if (options.inline) reading.inline = true;
  readCode([...words, ...options.decoded].join("\n"), reading);
}

/** Another language's code: hidden where it starts a process, else text Lervo cannot read. */
function readCode(code: string, reading: Reading): void {
  (STARTS_PROCESS.test(code) ? reading.hidden : reading.unread).push(code);
}

/**
 * What a program runs besides its operands. Its runs are noted before the code inside is read,
 * whose statements come after this one: a file it runs by a fixed name is the call's own code
 * when another statement wrote it, whatever code in another language ran before, as a Makefile.
 */
function readProgramCode(
  code: ProgramCode,
  words: readonly string[],
  depth: number,
  reading: Reading,
): void {
  const statement = reading.statements.length - 1;
  const text = words.join(" ");
  for (const file of code.files) addRun(reading, file, true, words);
  for (const { name, path } of code.fixed)
    // A name written as a path only runs a file another statement wrote as a path.
    reading.runs.push({ name, file: !path, text, statement, afterInline: false });
  if (code.interpreter !== null) readInterpreter(code.interpreter, [], [], reading);
  for (const value of code.values) readValue(value, text, depth, reading);
  for (const script of code.scripts) readText(script, depth + 1, reading);
  for (const command of code.commands) readWords(command, command, [], depth + 1, reading);
  // A command a program fills with its own operand runs on words Lervo cannot see.
  for (const command of code.fills)
    readWords([...command, XARGS_INPUT], command, [], depth + 1, reading);
}

/**
 * A configured value a program may run, as git runs `core.editor` or a remote's `ext::` command;
 * `text` is the statement that sets it.
 */
function readValue(value: string, text: string, depth: number, reading: Reading): void {
  const ext = gitExtCommand(value);
  if (NAMES_GH.test(value)) reading.unread.push(text);
  // A value set by an expansion could name any program, `gh` included.
  else if (EXPANSION.test(value)) reading.hidden.push(text);
  // `ext::sh -c g""h% pr% review% 1` runs `sh` with its own words, which hide `gh` from the text.
  else if (ext !== null) {
    if (ext.length > 0) readWords(ext, ext, [], depth + 1, reading);
  }
  // Any other value may be a command the program hands a shell.
  else readText(value, depth + 1, reading);
}

/**
 * What the variables a statement sets run: a value that names `gh`, a file of code, or a command
 * and an interpreter's options, which it returns to be read once the statement's own runs are
 * noted: they run with its program, not before it.
 */
function readAssignments(
  written: readonly string[],
  command: readonly string[],
  words: readonly string[],
  input: readonly string[],
  reading: Reading,
): Pick<AssignmentCode, "commands" | "interpreters"> {
  const code = shellAssignmentCode(written, command, words, input);
  reading.unread.push(...code.unread);
  reading.hidden.push(...code.hidden);
  for (const file of code.files) addRun(reading, file, true, written);
  return code;
}

/**
 * A `gh` command Lervo cannot read: one whose command or subcommand is an expansion, which could
 * be `pr review`, or a `gh api` call whose target it cannot see, is hidden; an alias or an
 * extension is unread. Null for a `gh` command the actions read.
 */
function ghUnreadable(words: readonly string[]): "hidden" | "unread" | null {
  if (EXPANSION.test(words[1] ?? "") || (words[1] !== "api" && EXPANSION.test(words[2] ?? "")))
    return "hidden";
  if (words[1] === "api") return apiTargetUnseen(words) ? "hidden" : null;
  return /^[a-z]/u.test(words[1] ?? "") && !GH_COMMANDS.has(words[1]!) ? "unread" : null;
}

function readWords(
  command: readonly string[],
  written: readonly string[],
  input: readonly string[],
  depth: number,
  reading: Reading,
): void {
  const words = shellRunWords(command);
  // A statement of assignments alone runs nothing but is kept: `D=~/orca` names a path.
  reading.statements.push({ words, written });
  const statement = reading.statements.length - 1;
  for (const file of shellWrittenFiles(words, written)) reading.writes.push({ ...file, statement });
  const { commands, interpreters } = readAssignments(written, command, words, input, reading);
  if (words.length > 0) readProgram(words, written, input, depth, reading);
  for (const options of interpreters) readInterpreterOptions(options, reading);
  // A command a variable names runs as the program it is set for runs a value.
  for (const value of commands) readValue(value, words.join(" "), depth, reading);
}

/** What a statement's program runs, read through each way it runs another. */
function readProgram(
  words: readonly string[],
  written: readonly string[],
  input: readonly string[],
  depth: number,
  reading: Reading,
): void {
  const program = words[0]!;
  const runAs = written.find((word) => runFile(word, false, "")?.name === program);
  addRun(reading, runAs ?? program, false, words);
  const code = programCode(words);
  if (code !== null) readProgramCode(code, words, depth, reading);
  // A program named by a variable or a substitution: what runs depends on text set elsewhere in
  // the command, or outside it, so the whole command is what Lervo cannot read.
  if (EXPANSION.test(program)) reading.hidden.push(reading.command);
  else if (SHELLS.has(program)) {
    const code = shellCode(words);
    if (code === "input") readInput(input, written, depth, reading);
    else if ("script" in code) readText(code.script, depth + 1, reading);
    else addRun(reading, code.file, true, words);
  } else if (program === "source" || program === ".") addRun(reading, words[1], true, words);
  else if (program === "eval") readText(words.slice(1).join(" "), depth + 1, reading);
  else if (program === "find")
    for (const run of findCommands(words)) readWords(run, run, [], depth + 1, reading);
  else if (program === "lervo" && words.includes("--"))
    // `lervo work wait --run -- <command>` and the like run the words after `--`.
    readWords(words.slice(words.indexOf("--") + 1), [], [], depth + 1, reading);
  else if (textRun(words) !== null) {
    const text = textRun(words)!;
    if (text === "input") readInput(input, written, depth, reading);
    else readText(text, depth + 1, reading);
  } else if (queuedCode(words) !== null) {
    const code = queuedCode(words)!;
    if (code === "input") readInput(input, written, depth, reading);
    else addRun(reading, code.file, true, words);
  } else if (INTERPRETER.test(program)) readInterpreter(words, written, input, reading);
  else if (program === "curl" || program === "wget") {
    // With no URL written out, a target set by an expansion could be anywhere, GitHub included.
    if (words.some((word) => SENDS.test(word)))
      (!words.some((word) => /^https?:\/\/[^$`]*$/u.test(word)) &&
      words.some((word) => EXPANSION.test(word))
        ? reading.hidden
        : reading.unread
      ).push(words.join(" "));
  } else if (program === "gh") {
    const unreadable = ghUnreadable(words);
    if (unreadable !== null) reading[unreadable].push(words.join(" "));
  } else if (
    !NEVER_RUNS.has(program) &&
    [...words.slice(1), ...written.filter((word) => ASSIGNMENT.test(word)), ...input].some((text) =>
      NAMES_GH.test(text),
    )
  )
    // A program Lervo does not read may run what its words or input name: `vim -c '!gh …'`.
    reading.unread.push([...written, ...input].join(" "));
}

/**
 * Each file the command runs that the call wrote itself: one another statement writes, or one it
 * runs as a script or by path after code in another language ran that may have written it. A
 * program run by name is the call's when another statement wrote it as a path, as into `~/bin`;
 * a statement's own operands, such as `bash x.sh`'s script, are what it reads, not what it wrote.
 */
function writtenRuns(reading: Reading): string[] {
  return reading.runs
    .filter(
      (run) =>
        (run.file && run.afterInline) ||
        reading.writes.some(
          (write) =>
            write.name === run.name &&
            write.statement !== run.statement &&
            (run.file || write.path),
        ),
    )
    .map((run) => run.text);
}

/** What `command` runs, as far as Lervo can read it. */
export function shellExecution(command: string): ShellExecution {
  const reading: Reading = {
    statements: [],
    unread: [],
    hidden: [],
    command,
    writes: [],
    runs: [],
    inline: false,
  };
  readText(command, 0, reading);
  const { statements, unread, hidden } = reading;
  return { statements, unread, hidden: [...hidden, ...writtenRuns(reading)] };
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
