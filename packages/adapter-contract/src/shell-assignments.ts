// The variables a shell command sets, read as code (ADR-0761): a program reads a command from its
// environment, as git does from `GIT_EDITOR`, `GIT_SSH_COMMAND`, or `GIT_PAGER` and `man` does
// from `MANPAGER`, so a variable set to `gh …` runs `gh` though no statement names it. A value
// that names `gh` is text Lervo cannot read; a command a variable names is read as statements, as
// the shell the program hands it to reads it; a variable that names a command or a file of code,
// set by an expansion, is code Lervo cannot see; one set to a path runs that file; and an
// interpreter's options, as `NODE_OPTIONS`, are read as its command line's options are.
import { optionValues } from "./shell-code-sources.js";
import { shellLeadingAssignments } from "./shell-statements.js";
import { shellRunAssignments } from "./shell-wrappers.js";

/** `gh` named as a word or a path's file name, or GitHub's API host: text that could reach it. */
export const NAMES_GH = /(?<![\w.-])gh(?![\w.-])|api\.github\.com/iu;
/** A variable assignment, `NAME=value`. */
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
/** A word an expansion or a substitution sets. */
export const EXPANSION = /[$`]/u;

/** Builtins whose operands are assignments: `export GIT_PAGER='gh …'`. */
const DECLARES = new Set(["export", "declare", "typeset", "local", "readonly"]);
/** Builtins that set a variable from their input or operands: `read X <<< 'gh …'`. */
const SETS_FROM_TEXT = new Set(["read", "mapfile", "readarray"]);
/**
 * Variables a program runs as a command: editors, pagers, a remote shell, a helper, and a value
 * git's configuration takes from the environment, as `GIT_CONFIG_VALUE_0` for `core.editor`.
 */
const NAMES_COMMAND =
  /(?:EDITOR|VISUAL|PAGER|SHELL|COMMAND|CMD|SSH|ASKPASS|BROWSER|DIFF|PROGRAM|EXEC|EXEC_PATH|LESSOPEN|LESSCLOSE)$|^PROMPT_COMMAND$|^GIT_CONFIG_VALUE_\d+$/u;
/**
 * Variables a program reads as a file of code: configuration, a startup file, a preload,
 * ripgrep's options (`--pre`), or a Brewfile.
 */
const NAMES_CODE_FILE =
  /^(?:GIT_CONFIG|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|BASH_ENV|ENV|ZDOTDIR|LD_PRELOAD|DYLD_\w+|RIPGREP_CONFIG_PATH|HOMEBREW_BUNDLE_FILE)$/u;
/** Variables of code Lervo does not read: git's quoted list of configured values. */
const NAMES_UNREAD_CODE = /^GIT_CONFIG_PARAMETERS$/u;
/**
 * Variables of an interpreter's options, which every run of it takes, with the interpreter, and
 * the options among them that load a file of code, as the file they load: `RUBYOPT=-r/tmp/x`
 * loads `/tmp/x.rb`.
 */
const LOADS: Readonly<
  Record<
    string,
    {
      readonly program: string;
      readonly options: readonly string[];
      readonly file: (name: string) => string;
    }
  >
> = {
  RUBYOPT: {
    program: "ruby",
    options: ["-r"],
    file: (name) => (/\.rb$/u.test(name) ? name : `${name}.rb`),
  },
  NODE_OPTIONS: {
    program: "node",
    options: ["-r", "--require", "--import", "--loader", "--experimental-loader"],
    file: (name) => (/\.[cm]?[jt]s$/u.test(name) ? name : `${name}.js`),
  },
  PERL5OPT: {
    program: "perl",
    options: ["-M", "-m"],
    file: (name) => `${name.replace(/=.*$/su, "").replaceAll("::", "/")}.pm`,
  },
};

/** What the variables a statement sets run. */
export interface AssignmentCode {
  /** Assignments whose value names `gh`: text Lervo cannot read. */
  readonly unread: readonly string[];
  /** Assignments of code Lervo cannot see: a command or a file of code set by an expansion. */
  readonly hidden: readonly string[];
  /** Commands they name, each shell text a program hands a shell. */
  readonly commands: readonly string[];
  /** Files of code they name, which a program runs as scripts. */
  readonly files: readonly string[];
  /** An interpreter's options they set, as its command line: `["node", "--import=data:…"]`. */
  readonly interpreters: readonly (readonly string[])[];
}

/** How a program runs the value of a variable named `name`, or null for a plain value. */
function codeKind(name: string): "command" | "file" | "unread" | "loads" | null {
  if (NAMES_COMMAND.test(name)) return "command";
  if (NAMES_CODE_FILE.test(name)) return "file";
  if (NAMES_UNREAD_CODE.test(name)) return "unread";
  return Object.hasOwn(LOADS, name) ? "loads" : null;
}

/**
 * The variables a statement sets: its leading assignments, those `env` or `sudo` passes on, an
 * `export`'s operands, and `printf -v`'s or `read`'s value.
 */
function assignments(
  written: readonly string[],
  command: readonly string[],
  words: readonly string[],
  input: readonly string[],
): { set: string[]; text: string[] } {
  const set = [...shellLeadingAssignments(written), ...shellRunAssignments(command)];
  const program = words[0];
  if (program !== undefined && DECLARES.has(program))
    set.push(...words.slice(1).filter((word) => ASSIGNMENT.test(word)));
  const text: string[] = [];
  if (program !== undefined && SETS_FROM_TEXT.has(program)) text.push(...words.slice(1), ...input);
  else if (program === "printf" && words.some((word) => /^-v/u.test(word)))
    text.push(...words.slice(1));
  return { set, text };
}

/** What the variables a statement sets run, read from its words as written and as run. */
export function shellAssignmentCode(
  written: readonly string[],
  command: readonly string[],
  words: readonly string[],
  input: readonly string[],
): AssignmentCode {
  const unread: string[] = [];
  const hidden: string[] = [];
  const commands: string[] = [];
  const files: string[] = [];
  const interpreters: string[][] = [];
  const { set, text } = assignments(written, command, words, input);
  for (const assignment of set) {
    const name = assignment.slice(0, assignment.indexOf("="));
    const value = assignment.slice(name.length + 1);
    const kind = codeKind(name);
    if (NAMES_GH.test(value)) unread.push(assignment);
    else if (kind === null) continue;
    else if (kind === "unread" || EXPANSION.test(value)) hidden.push(assignment);
    else if (kind === "command") commands.push(value);
    else if (kind === "file") files.push(...value.trim().split(/\s+/u).slice(0, 1));
    else {
      const loads = LOADS[name]!;
      const options = value.trim().split(/\s+/u);
      interpreters.push([loads.program, ...options]);
      files.push(...optionValues(options, loads.options).map(loads.file));
    }
  }
  const named = text.find((word) => NAMES_GH.test(word));
  if (named !== undefined) unread.push([...words, ...input].join(" "));
  return { unread, hidden, commands, files: files.filter((file) => file !== ""), interpreters };
}
