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
 * Variables a program runs as a command: editors, pagers, a remote shell (`GIT_SSH`, rsync's
 * `RSYNC_RSH`), a helper, and a value git's configuration takes from the environment, as
 * `GIT_CONFIG_VALUE_0` for `core.editor`.
 */
const NAMES_COMMAND =
  /(?:EDITOR|VISUAL|PAGER|SHELL|COMMAND|CMD|SSH|RSH|ASKPASS|BROWSER|DIFF|PROGRAM|EXEC|EXEC_PATH|LESSOPEN|LESSCLOSE)$|^PROMPT_COMMAND$|^GIT_CONFIG_VALUE_\d+$/u;
/**
 * Variables a program reads as a file of code: configuration, a startup file, a preload,
 * ripgrep's options (`--pre`), or a Brewfile.
 */
const NAMES_CODE_FILE =
  /^(?:GIT_CONFIG|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|BASH_ENV|ENV|ZDOTDIR|LD_PRELOAD|DYLD_\w+|RIPGREP_CONFIG_PATH|HOMEBREW_BUNDLE_FILE)$/u;
/**
 * Variables of code Lervo does not read: git's quoted list of configured values, and a package
 * manager's configuration, any key of which npm, pnpm, and Yarn take from the environment, such as
 * `npm_config_node_options` or `YARN_YARN_PATH`, read in any case.
 */
const NAMES_UNREAD_CODE = /^GIT_CONFIG_PARAMETERS$|^npm_config_|^YARN_/iu;
/** An interpreter's options split at whitespace, as Ruby and Perl split `RUBYOPT` and `PERL5OPT`. */
const spaceWords = (value: string): string[] => value.trim().split(/\s+/u);

/**
 * `NODE_OPTIONS` split as Node splits it: only a space outside double quotes ends a word, the
 * quotes are dropped, and a backslash inside them takes the next character as it is.
 */
function nodeOptionWords(value: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quoted = false;
  for (let at = 0; at < value.length; at += 1) {
    let character = value[at]!;
    if (character === "\\" && quoted && at + 1 < value.length) character = value[(at += 1)]!;
    else if (character === '"') {
      quoted = !quoted;
      continue;
    } else if (character === " " && !quoted) {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    word = (word ?? "") + character;
  }
  if (word !== null) words.push(word);
  return words;
}

/**
 * Variables of an interpreter's options, which every run of it takes, with the interpreter, how
 * it splits them into words, and the options among them that load a file of code, as each file
 * they may load: `RUBYOPT=-r/tmp/x` loads `/tmp/x.rb`.
 */
const LOADS: Readonly<
  Record<
    string,
    {
      readonly program: string;
      readonly words: (value: string) => string[];
      readonly options: readonly string[];
      readonly file: (name: string) => string[];
    }
  >
> = {
  RUBYOPT: {
    program: "ruby",
    words: spaceWords,
    options: ["-r"],
    file: (name) => [/\.rb$/u.test(name) ? name : `${name}.rb`],
  },
  NODE_OPTIONS: {
    program: "node",
    words: nodeOptionWords,
    options: ["-r", "--require", "--import", "--loader", "--experimental-loader"],
    file: (name) => [/\.[cm]?[jt]s$/u.test(name) ? name : `${name}.js`],
  },
  // Bun splits `BUN_OPTIONS` at whitespace and keeps quotes; a preload, a bunfig, and an env file
  // are each read before the script, and a preload named without an extension is found by any.
  BUN_OPTIONS: {
    program: "bun",
    words: spaceWords,
    options: ["-r", "--preload", "--require", "--import", "--config", "--env-file"],
    file: (name) =>
      /\.[a-z]+$/u.test(name)
        ? [name]
        : [name, ...[".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs"].map((end) => `${name}${end}`)],
  },
  PERL5OPT: {
    program: "perl",
    words: spaceWords,
    options: ["-M", "-m"],
    file: (name) => [`${name.replace(/=.*$/su, "").replaceAll("::", "/")}.pm`],
  },
};

/**
 * The files an interpreter's own command line loads with the options its variable takes, as
 * `node -r /tmp/n a.js` loads `/tmp/n.js` as `NODE_OPTIONS='-r /tmp/n'` does, and the positions
 * of the words those options take, which are not its script.
 */
export function interpreterLoads(words: readonly string[]): { files: string[]; values: number[] } {
  const program = words[0]?.replace(/(?:js|[\d.]+)$/u, "");
  const loads = Object.values(LOADS).find((variable) => variable.program === program);
  if (loads === undefined) return { files: [], values: [] };
  const values = words.flatMap((word, at) =>
    at > 0 && loads.options.includes(word) && at + 1 < words.length ? [at + 1] : [],
  );
  return { files: optionValues(words.slice(1), loads.options).flatMap(loads.file), values };
}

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

/**
 * How a program runs the value of a variable named `name`, or null for a plain value. A package
 * manager's configuration is read first: `NPM_CONFIG_SCRIPT_SHELL` ends as a shell's variable
 * does, but npm takes it in any case as its `script-shell` key, not as a command.
 */
function codeKind(name: string): "command" | "file" | "unread" | "loads" | null {
  if (NAMES_UNREAD_CODE.test(name)) return "unread";
  if (NAMES_COMMAND.test(name)) return "command";
  if (NAMES_CODE_FILE.test(name)) return "file";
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
      const options = loads.words(value);
      interpreters.push([loads.program, ...options]);
      files.push(...optionValues(options, loads.options).flatMap(loads.file));
    }
  }
  const named = text.find((word) => NAMES_GH.test(word));
  if (named !== undefined) unread.push([...words, ...input].join(" "));
  return { unread, hidden, commands, files: files.filter((file) => file !== ""), interpreters };
}
