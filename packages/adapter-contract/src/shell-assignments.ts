// The variables a shell command sets, read as code (ADR-0761): a program reads a command from its
// environment, as git does from `GIT_EDITOR`, `GIT_SSH_COMMAND`, or `GIT_PAGER` and `man` does
// from `MANPAGER`, so a variable set to `gh …` runs `gh` though no statement names it. A value
// that names `gh` is text Lervo cannot read; a variable that names a command, set by an expansion,
// is code Lervo cannot see; and one set to a path runs that file.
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
/** Variables a program runs as a command: editors, pagers, a remote shell, a helper. */
const NAMES_COMMAND =
  /(?:EDITOR|VISUAL|PAGER|SHELL|COMMAND|CMD|SSH|ASKPASS|BROWSER|DIFF|PROGRAM|EXEC|EXEC_PATH|LESSOPEN|LESSCLOSE)$|^PROMPT_COMMAND$/u;
/** Variables a program reads as a file of code: configuration, a startup file, a preload. */
const NAMES_CODE_FILE = /^(?:GIT_CONFIG\w*|BASH_ENV|ENV|ZDOTDIR|LD_PRELOAD|DYLD_\w+)$/u;

/** What the variables a statement sets run. */
export interface AssignmentCode {
  /** Assignments whose value names `gh`: text Lervo cannot read. */
  readonly unread: readonly string[];
  /** Assignments of a command or a file of code by an expansion: code Lervo cannot see. */
  readonly hidden: readonly string[];
  /** Files they run: a command's program, or a file of code, as a `script`. */
  readonly runs: readonly { readonly word: string; readonly script: boolean }[];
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
  const runs: { word: string; script: boolean }[] = [];
  const { set, text } = assignments(written, command, words, input);
  for (const assignment of set) {
    const name = assignment.slice(0, assignment.indexOf("="));
    const value = assignment.slice(name.length + 1);
    const script = NAMES_CODE_FILE.test(name);
    if (NAMES_GH.test(value)) unread.push(assignment);
    else if (!script && !NAMES_COMMAND.test(name)) continue;
    else if (EXPANSION.test(value)) hidden.push(assignment);
    else {
      const first = value.trim().split(/\s+/u)[0];
      if (first !== undefined && first !== "") runs.push({ word: first, script });
    }
  }
  const named = text.find((word) => NAMES_GH.test(word));
  if (named !== undefined) unread.push([...words, ...input].join(" "));
  return { unread, hidden, runs };
}
