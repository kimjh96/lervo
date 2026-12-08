// What a shell command runs, read through every way one command runs another (ADR-0743): the
// statements it runs, a shell's `-c` script, `eval`, a here-document or here-string fed to a
// shell, command substitutions, `find -exec`, and the command `watch` or `ssh` runs; and the text
// it runs that Lervo cannot read as statements, such as another language's code; and the code it
// runs that Lervo cannot see at all, such as code fed to a shell on a pipe or a program named by a
// variable. A rule that denies a call reads all three: a statement it can read is judged, text it
// cannot read is refused when it could be doing what the rule denies, and code it cannot see is
// refused. A script file, a Makefile, or a package script is repository code, not the call's,
// unless the same call writes the file and runs it, or an earlier call the reader names wrote it
// (ADR-0761). What a program runs through an option or a fixed file is in `shell-program-code.ts`;
// what a variable it is given runs is in `shell-assignments.ts`.
import {
  EXPANSION,
  interpreterLoads,
  NAMES_GH,
  shellAssignmentCode,
  type AssignmentCode,
} from "./shell-assignments.js";
import {
  findCommands,
  hereStrings,
  interpreterCode,
  interpreterExpansions,
  parallelCommands,
  queuedCode,
  shellCode,
  textRun,
} from "./shell-code-sources.js";
import { gitExtCommand } from "./shell-git-code.js";
import { programCode, type ProgramCode } from "./shell-program-code.js";
import { INTERPRETER, programUnread, SHELLS, STARTS_PROCESS } from "./shell-program-kinds.js";
import {
  callWrittenRuns,
  earlierWritesRun,
  inputFile,
  readsAsShell,
  runFile,
  shellDefiniteWrites,
  shellWrittenFiles,
  type CommandRun,
  type CommandWrite,
  type RunFile,
  type RunHow,
  type WrittenFile,
} from "./shell-run-files.js";
import { shellLoopRepeats } from "./shell-loops.js";
import { shellCommandWords, shellStatements, type Words } from "./shell-statements.js";
import { shellEvaluatesValue, shellSubstitutions } from "./shell-substitutions.js";
import { shellExpansions } from "./shell-word-expansions.js";
import { shellRunRepeats, shellRunWords, XARGS_INPUT } from "./shell-wrappers.js";

/** How deep Lervo follows a script or a command inside another; anything deeper is hidden. */
const MAXIMUM_DEPTH = 4;
/**
 * Programs that run what they are given once, after they start. Any other may run it again, as
 * `find -exec`, `watch`, or `parallel` do, and a later run may run a file an earlier one wrote.
 */
const RUNS_ONCE = new Set([...SHELLS, "eval", "source", ".", "lervo", "ssh", "at", "batch"]);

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
  /** The files it surely writes, for a later call that runs one (`shellDefiniteWrites`). */
  readonly written: readonly WrittenFile[];
}

type Reading = {
  /** The files earlier calls wrote: a file the command runs among them is read as its code. */
  earlier: readonly WrittenFile[];
  /** Those already read, so a file that runs itself is read once. */
  readEarlier: Set<WrittenFile>;
  /**
   * The files the statement being read runs, whose earlier text is read once it is read, as the
   * statement runs them: more than once or not.
   */
  pending: { run: RunFile; how: RunHow; repeats: boolean }[];
  written: WrittenFile[];
  statements: ShellRunStatement[];
  unread: string[];
  hidden: string[];
  command: string;
  /** The files the command writes. */
  writes: CommandWrite[];
  /** The files it runs, judged once every write is known. */
  runs: CommandRun[];
  /**
   * By statement, the index past the last statement whose writes it does not run: where it runs
   * once, itself and those its program runs, which start after it; where it may run again, none.
   */
  ends: number[];
  /**
   * Whether what is read now may run more than once: in a loop, or run by `xargs` or a program not
   * in `RUNS_ONCE`.
   */
  repeats: boolean;
  /** Whether it has run code written in the call in another language so far. */
  inline: boolean;
  /** Whether the shell may make a text the statement read now runs other than it is written. */
  made: (text: string) => boolean;
};

/** Reads with `repeats` saying whether what `read` reads may run more than once. */
function readRepeating(reading: Reading, repeats: boolean, read: () => void): void {
  const outer = reading.repeats;
  reading.repeats = repeats;
  read();
  reading.repeats = outer;
}

function readText(text: string, depth: number, reading: Reading): void {
  if (depth > MAXIMUM_DEPTH) {
    // Lervo stops looking here, so the text is code it did not see.
    reading.hidden.push(text);
    return;
  }
  const statements = shellStatements(text);
  // A loop may run the statements of its body, and the substitutions in them, more than once.
  const loops = shellLoopRepeats(statements.map((statement) => statement.words));
  statements.forEach((statement, at) =>
    readRepeating(reading, reading.repeats || loops[at]!, () =>
      readStatement(statement, depth, reading),
    ),
  );
  // Which statement a substitution is in is not kept, so a loop anywhere in the text repeats it.
  readRepeating(reading, reading.repeats || loops.includes(true), () => {
    for (const inner of shellSubstitutions(text)) readText(inner, depth + 1, reading);
  });
  if (shellEvaluatesValue(text)) reading.hidden.push(text);
}

function readStatement(statement: Words, depth: number, reading: Reading): void {
  const input = [...(statement.bodies ?? []), ...hereStrings(statement.words)];
  const outer = reading.made;
  const made = shellExpansions(statement);
  // What `xargs` fills in is its input, which Lervo never sees.
  reading.made = (text) => text.includes(XARGS_INPUT) || made(text);
  readWords(shellCommandWords(statement.words), statement.words, input, depth, reading);
  reading.made = outer;
  // Its own statements come first, so what it runs from an earlier call's file reads after it.
  for (const { run, how, repeats } of reading.pending.splice(0))
    readRepeating(reading, repeats, () => readEarlierWrites(run, how, depth + 1, reading));
}

/**
 * Notes a file the command runs, a script or a program, to be judged against what it writes and
 * against what earlier calls wrote. `how` says what runs it: a shell, the file itself, or another
 * program, such as an interpreter its script.
 */
function addRun(
  reading: Reading,
  word: string | undefined,
  script: boolean,
  text: readonly string[],
  how: RunHow = "program",
): void {
  const run = runFile(word, script, text.join(" "));
  const statement = reading.statements.length - 1;
  if (run === null) return;
  reading.runs.push({ ...run, statement, afterInline: reading.inline });
  reading.pending.push({ run, how, repeats: reading.repeats });
}

/**
 * The text an earlier call wrote to a file the command runs is the command's own code (ADR-0761):
 * read as shell statements where a shell reads it, else as another language's code. A file whose
 * text no earlier call shows, such as a copy or a compiler's output, is code Lervo cannot see.
 */
function readEarlierWrites(run: RunFile, how: RunHow, depth: number, reading: Reading): void {
  for (const file of earlierWritesRun(run, reading.earlier)) {
    if (reading.readEarlier.has(file)) continue;
    reading.readEarlier.add(file);
    if (file.content === null) reading.hidden.push(run.text);
    else if (readsAsShell(how, file.content)) readText(file.content, depth, reading);
    else readCode(file.content, reading);
  }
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
    else addRun(reading, file, true, written, "shell");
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
  const loads = interpreterLoads(words);
  const operand = words.findIndex(
    (word, at) => at > 0 && !word.startsWith("-") && !loads.values.includes(at),
  );
  const inline =
    input.length > 0 || options.inline || (/awk$/u.test(words[0]!) && !words.includes("-f"));
  // What it loads runs before its script; code it loads may write a file a later statement runs.
  for (const file of loads.files) addRun(reading, file, true, words);
  // An option's value may name a file it reads code or options from: `node --env-file=e.env`.
  for (const word of words.slice(1, operand === -1 ? undefined : operand))
    if (/^-[^=]*=./u.test(word)) addRun(reading, word.slice(word.indexOf("=") + 1), true, words);
  if (!inline && operand !== -1) addRun(reading, words[operand], true, words);
  if (inline || options.decoded.length > 0) reading.inline = true;
  // An option an expansion makes may load or run code, `node $(echo -r ./h.js) a.js`, and code an
  // expansion makes or no word shows is code Lervo cannot see: `python3 -c "$CODE"`,
  // `python3 <<<"$CODE"`, `pwsh -enc <base64>`.
  if (
    options.hidden ||
    interpreterExpansions(words, loads.values, reading.made).length > 0 ||
    input.some(reading.made)
  )
    reading.hidden.push(words.join(" "));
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
  if (options.inline || options.decoded.length > 0) reading.inline = true;
  readCode([...words, ...options.decoded].join("\n"), reading);
}

/** Another language's code: hidden where it starts a process, else text Lervo cannot read. */
function readCode(code: string, reading: Reading): void {
  (STARTS_PROCESS.test(code) ? reading.hidden : reading.unread).push(code);
}

/**
 * What a program runs besides its operands. Its runs are noted before the code inside is read,
 * whose statements come after this one: a file it runs by a fixed name is the call's own code
 * when another statement wrote it, whatever code in another language ran before, as a Makefile,
 * and so is code an option sets that Lervo does not read.
 */
function readProgramCode(
  code: ProgramCode,
  words: readonly string[],
  depth: number,
  reading: Reading,
): void {
  const statement = reading.statements.length - 1;
  const text = words.join(" ");
  if (code.hidden.length > 0) reading.hidden.push(text);
  for (const name of code.writes) {
    reading.writes.push({ name, path: false, statement });
    reading.written.push({ name, path: false, content: null });
  }
  for (const file of code.files) addRun(reading, file, true, words);
  for (const { name, path } of code.fixed) {
    // A name written as a path only runs a file another statement wrote as a path.
    reading.runs.push({ name, file: !path, text, statement, afterInline: false });
    reading.pending.push({
      run: { name, file: !path, text },
      how: "program",
      repeats: reading.repeats,
    });
  }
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

function readWords(
  command: readonly string[],
  written: readonly string[],
  input: readonly string[],
  depth: number,
  reading: Reading,
): void {
  // A program runs another's words, as `find -exec` or `lervo … --` does, with no end of its own:
  // past the same depth as a text, they are code Lervo did not see.
  if (depth > MAXIMUM_DEPTH) {
    reading.hidden.push(written.join(" "));
    return;
  }
  const words = shellRunWords(command);
  // A statement of assignments alone runs nothing but is kept: `D=~/orca` names a path.
  reading.statements.push({ words, written });
  const statement = reading.statements.length - 1;
  for (const file of shellWrittenFiles(words, written)) reading.writes.push({ ...file, statement });
  reading.written.push(...shellDefiniteWrites(words, written, input));
  const repeats = reading.repeats || shellRunRepeats(command);
  readRepeating(reading, repeats, () => {
    const { commands, interpreters } = readAssignments(written, command, words, input, reading);
    if (words.length > 0) readProgram(words, written, input, depth, reading);
    for (const options of interpreters) readInterpreterOptions(options, reading);
    // A command a variable names runs as the program it is set for runs a value.
    for (const value of commands) readValue(value, words.join(" "), depth, reading);
  });
  // Run once, it starts before every statement its program runs, so neither it nor they wrote what
  // it runs; run again, it may run a file it or one of them wrote the time before.
  reading.ends[statement] = repeats ? statement : reading.statements.length;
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
  addRun(reading, runAs ?? program, false, words, "self");
  const repeats = reading.repeats || !RUNS_ONCE.has(program);
  readRepeating(reading, repeats, () => readProgramRuns(words, written, input, depth, reading));
}

/** What a program runs besides itself: what it is given, read as the program runs it. */
function readProgramRuns(
  words: readonly string[],
  written: readonly string[],
  input: readonly string[],
  depth: number,
  reading: Reading,
): void {
  const program = words[0]!;
  const code = programCode(words);
  if (code !== null) readProgramCode(code, words, depth, reading);
  // A program named by a variable or a substitution, or one the shell makes of a pattern or zsh's
  // `=name`, `{gh,pr} review` or `g? pr review`: what runs depends on text set elsewhere or on the
  // files there, so the whole command is what Lervo cannot read.
  if (EXPANSION.test(program) || reading.made(program)) reading.hidden.push(reading.command);
  else if (SHELLS.has(program)) {
    const code = shellCode(words);
    if (code === "input") readInput(input, written, depth, reading);
    else if ("script" in code) readText(code.script, depth + 1, reading);
    else addRun(reading, code.file, true, words, "shell");
  } else if (program === "source" || program === ".")
    addRun(reading, words[1], true, words, "shell");
  else if (program === "eval") readText(words.slice(1).join(" "), depth + 1, reading);
  else if (program === "find")
    for (const run of findCommands(words)) readWords(run, run, [], depth + 1, reading);
  else if (program === "lervo" && words.includes("--")) {
    // `lervo work wait --run -- <command>` and the like run the words after `--`, as written: a
    // script named by its path is the file it runs, judged against what the call wrote.
    const command = words.slice(words.indexOf("--") + 1);
    readWords(command, command, [], depth + 1, reading);
  } else if (program === "parallel" && parallelCommands(words) !== null) {
    const { texts, files } = parallelCommands(words)!;
    for (const text of texts) readText(text, depth + 1, reading);
    for (const file of files) addRun(reading, file, true, words, "shell");
  } else if (textRun(words) !== null) {
    const text = textRun(words)!;
    if (text === "input") readInput(input, written, depth, reading);
    else readText(text, depth + 1, reading);
  } else if (queuedCode(words) !== null) {
    const code = queuedCode(words)!;
    if (code === "input") readInput(input, written, depth, reading);
    else addRun(reading, code.file, true, words, "shell");
  } else if (INTERPRETER.test(program)) readInterpreter(words, written, input, reading);
  else {
    const unread = programUnread(words, written, input);
    if (unread !== null) reading[unread.into].push(unread.text);
  }
}

/**
 * What `command` runs, as far as Lervo can read it; `earlier` are the files earlier calls of the
 * same turn wrote, whose text is the command's code where it runs one (ADR-0761).
 */
export function shellExecution(
  command: string,
  earlier: readonly WrittenFile[] = [],
): ShellExecution {
  const reading: Reading = {
    earlier,
    readEarlier: new Set(),
    pending: [],
    written: [],
    statements: [],
    unread: [],
    hidden: [],
    command,
    writes: [],
    runs: [],
    ends: [],
    repeats: false,
    inline: false,
    made: shellExpansions({ words: [], expanded: [] }),
  };
  readText(command, 0, reading);
  const { statements, unread, hidden, written } = reading;
  return {
    statements,
    unread,
    hidden: [...hidden, ...callWrittenRuns(reading.runs, reading.writes, reading.ends)],
    written,
  };
}
