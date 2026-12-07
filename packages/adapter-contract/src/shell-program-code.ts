// The code a program runs though its operands are never commands (ADR-0761): what an option, a
// subcommand, or a configured value hands a shell, as `git rebase -x`, `git bisect run`, a
// `git config` alias, `man -P`, and `rg --pre` do; and the files it runs by a fixed name, such as
// a Makefile, a git hook, or a package's scripts, which are the call's own code when the call
// writes them. What git runs is in `shell-git-code.ts`.
import { optionValues } from "./shell-code-sources.js";
import { gitCode } from "./shell-git-code.js";

/** What a program runs besides its operands. Every list may be empty. */
export interface ProgramCode {
  /** Shell text it hands a shell. */
  readonly scripts: readonly string[];
  /** Commands it runs as words, program first. */
  readonly commands: readonly (readonly string[])[];
  /** Commands it runs with its own operand added, as `rg --pre` runs on each file it finds. */
  readonly fills: readonly (readonly string[])[];
  /**
   * Configured values it may run as a shell command, as git runs `core.editor`: each is read as
   * statements, and is hidden when an expansion sets it.
   */
  readonly values: readonly string[];
  /** Files an option names that it runs as scripts: `make -f x.mk`. */
  readonly files: readonly string[];
  /**
   * Files it runs by a fixed name, wherever the call writes one: a Makefile, a git hook. `path`
   * holds only for a write named by a path, as `.git/config` is.
   */
  readonly fixed: readonly { readonly name: string; readonly path: boolean }[];
  /** Another language's code it runs, as an interpreter's words: `brew ruby -e …`. */
  readonly interpreter: readonly string[] | null;
}

const NONE: ProgramCode = {
  scripts: [],
  commands: [],
  fills: [],
  values: [],
  files: [],
  fixed: [],
  interpreter: null,
};

const MAKEFILES = ["Makefile", "makefile", "GNUmakefile"].map((name) => ({ name, path: false }));
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
/** `git filter-repo`'s options whose value is Python code it runs on each object. */
const FILTER_REPO_CALLBACKS = [
  "--filename-callback",
  "--file-info-callback",
  "--message-callback",
  "--name-callback",
  "--email-callback",
  "--refname-callback",
  "--blob-callback",
  "--commit-callback",
  "--tag-callback",
  "--reset-callback",
];

function brewCode(words: readonly string[]): ProgramCode {
  const at = words.findIndex((word, index) => index > 0 && !word.startsWith("-"));
  const command = at === -1 ? undefined : words[at];
  const operands = words.slice(at + 1);
  if (command === "bundle") {
    const exec = operands.indexOf("exec");
    const files = optionValues(operands, ["--file"]);
    return {
      ...NONE,
      commands: exec === -1 ? [] : [operands.slice(exec + 1)],
      // A Brewfile is Ruby code; `--file=-` reads it from standard input.
      files: files.filter((file) => file !== "-"),
      interpreter: files.includes("-") ? ["ruby"] : null,
      fixed: [{ name: "Brewfile", path: false }],
    };
  }
  if (command === "sh") return { ...NONE, scripts: optionValues(operands, ["--cmd", "-c"]) };
  if (command === "ruby" || command === "irb")
    return { ...NONE, interpreter: ["ruby", ...operands] };
  return NONE;
}

/**
 * What `words` runs besides its operands, for a program that runs code that way; null for any
 * other program.
 */
export function programCode(words: readonly string[]): ProgramCode | null {
  const program = words[0];
  if (program === "git") return gitCode(words);
  if (program === "brew") return brewCode(words);
  if (program === "git-filter-repo") {
    const callbacks = optionValues(words, FILTER_REPO_CALLBACKS);
    return callbacks.length === 0
      ? NONE
      : { ...NONE, interpreter: ["python3", "-c", callbacks.join("\n")] };
  }
  if (program === "man")
    return {
      ...NONE,
      scripts: [
        ...optionValues(words, ["-P", "--pager"]),
        ...optionValues(words, ["-H", "--html"], true),
      ],
    };
  if (program === "ag" || program === "ack")
    return { ...NONE, scripts: optionValues(words, ["--pager"]) };
  if (program === "rg")
    return {
      ...NONE,
      fills: optionValues(words, ["--pre", "--hostname-bin"]).map((value) => [value]),
    };
  if (program === "make" || program === "gmake")
    return {
      ...NONE,
      files: optionValues(words, ["-f", "--file", "--makefile"]),
      fixed: MAKEFILES,
    };
  if (program !== undefined && PACKAGE_MANAGERS.has(program))
    return { ...NONE, fixed: [{ name: "package.json", path: false }] };
  return null;
}
