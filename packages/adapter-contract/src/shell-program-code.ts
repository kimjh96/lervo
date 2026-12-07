// The code a program runs though its operands are never commands (ADR-0761): what an option, a
// subcommand, or a configured value hands a shell, as `git rebase -x`, `git bisect run`, a
// `git config` alias, `man -P`, and `rg --pre` do; and the files it runs by a fixed name, such as
// a Makefile, a git hook, or a package's scripts, which are the call's own code when the call
// writes them.
import { gitConfigValues } from "./shell-code-sources.js";

/** What a program runs besides its operands. Every list may be empty. */
export interface ProgramCode {
  /** Shell text it hands a shell. */
  readonly scripts: readonly string[];
  /** Commands it runs as words, program first. */
  readonly commands: readonly (readonly string[])[];
  /** Values that may name a program it runs, which Lervo cannot read as statements. */
  readonly values: readonly string[];
  /** Files an option names that it runs as scripts: `make -f x.mk`. */
  readonly files: readonly string[];
  /** Programs it runs by name: `git x` runs `git-x` when no built-in or alias is `x`. */
  readonly programs: readonly string[];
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
  values: [],
  files: [],
  programs: [],
  fixed: [],
  interpreter: null,
};

/** git's options before its command whose value is the next word. */
const GIT_TAKES_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--list-cmds",
]);
/** Each git command's options whose value is shell code git runs. */
const GIT_CODE_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  rebase: ["-x", "--exec"],
  difftool: ["-x", "--extcmd"],
  "filter-branch": [
    "--setup",
    "--env-filter",
    "--tree-filter",
    "--index-filter",
    "--parent-filter",
    "--msg-filter",
    "--commit-filter",
    "--tag-name-filter",
  ],
  "send-email": ["--to-cmd", "--cc-cmd", "--header-cmd", "--sendmail-cmd", "--smtp-server"],
  clone: ["-u", "--upload-pack"],
  fetch: ["--upload-pack"],
  pull: ["--upload-pack"],
  "ls-remote": ["--upload-pack", "--exec"],
  push: ["--receive-pack", "--exec"],
  archive: ["--exec"],
  instaweb: ["-d", "--httpd", "-b", "--browser"],
};
/** Options whose value is optional, so only `-Ovalue` or `--option=value` carries one. */
const GIT_OPTIONAL_CODE: Readonly<Record<string, readonly string[]>> = {
  grep: ["-O", "--open-files-in-pager"],
};
/** The hooks git runs from a repository's hooks directory, and the configuration it reads. */
const GIT_FIXED = [
  ..."applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-push pre-receive update proc-receive post-receive post-update reference-transaction push-to-checkout pre-auto-gc post-rewrite sendemail-validate fsmonitor-watchman post-index-change"
    .split(" ")
    .map((name) => ({ name, path: false })),
  // Written as a path only: `config` alone is too common a file name to be git's.
  { name: "config", path: true },
  { name: ".gitconfig", path: false },
];
const MAKEFILES = ["Makefile", "makefile", "GNUmakefile"].map((name) => ({ name, path: false }));
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/**
 * The values of `options` in `words`: `-x value`, `--exec value`, `--exec=value`, or `-xvalue`;
 * with `optional`, only the forms that join the value to the option.
 */
function optionValues(
  words: readonly string[],
  options: readonly string[],
  optional = false,
): string[] {
  const values: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    for (const option of options) {
      if (word === option && !optional && words[at + 1] !== undefined) {
        values.push(words[at + 1]!);
        at += 1;
      } else if (option.startsWith("--") && word.startsWith(`${option}=`))
        values.push(word.slice(option.length + 1));
      else if (!option.startsWith("--") && word.startsWith(option) && word.length > option.length)
        values.push(word.slice(option.length));
      else continue;
      break;
    }
  }
  return values;
}

/** Where git's command word is: past its own options and their values. */
function gitCommandAt(words: readonly string[]): number {
  let at = 1;
  while (at < words.length && words[at]!.startsWith("-"))
    at += GIT_TAKES_VALUE.has(words[at]!) ? 2 : 1;
  return at;
}

/** A `git config` call's values, and the shell code of an alias it sets that starts with `!`. */
function gitConfigSets(operands: readonly string[]): { scripts: string[]; values: string[] } {
  const scripts: string[] = [];
  const values: string[] = [];
  operands.forEach((word, at) => {
    if (word.startsWith("-")) return;
    if (/^alias\./iu.test(operands[at - 1] ?? "") && word.startsWith("!"))
      scripts.push(word.slice(1));
    else values.push(word);
  });
  return { scripts, values };
}

function gitCode(words: readonly string[]): ProgramCode {
  const global = gitConfigValues(words);
  const at = gitCommandAt(words);
  const command = words[at];
  const operands = words.slice(at + 1);
  const scripts = [...global.code];
  const values = [...global.values];
  const commands: string[][] = [];
  // An included configuration file is configuration git reads, aliases and pagers included.
  const files = global.values.flatMap(
    (value) => /^include(?:If\.[^=]*)?\.path=(.+)$/isu.exec(value)?.[1] ?? [],
  );
  if (command === "config") {
    files.push(
      ...operands.filter((_, at) => /^include(?:If\..*)?\.path$/iu.test(operands[at - 1] ?? "")),
    );
    const set = gitConfigSets(operands);
    scripts.push(...set.scripts);
    values.push(...set.values);
  } else if (command === "bisect" && operands[0] === "run") commands.push(operands.slice(1));
  else if (command === "submodule") {
    const foreach = operands.indexOf("foreach");
    if (foreach !== -1) {
      const rest = operands.slice(foreach + 1);
      const first = rest.findIndex((word) => !word.startsWith("-"));
      if (first !== -1) scripts.push(rest.slice(first).join(" "));
    }
  } else if (command !== undefined) {
    scripts.push(
      ...optionValues(operands, GIT_CODE_OPTIONS[command] ?? []),
      ...optionValues(operands, GIT_OPTIONAL_CODE[command] ?? [], true),
    );
  }
  return {
    ...NONE,
    scripts,
    commands,
    values,
    files,
    // A command that is no built-in or alias runs the program `git-<command>` on the path.
    programs: command === undefined || command.startsWith("-") ? [] : [`git-${command}`],
    fixed: GIT_FIXED,
  };
}

function brewCode(words: readonly string[]): ProgramCode {
  const at = words.findIndex((word, index) => index > 0 && !word.startsWith("-"));
  const command = at === -1 ? undefined : words[at];
  const operands = words.slice(at + 1);
  if (command === "bundle") {
    const exec = operands.indexOf("exec");
    return {
      ...NONE,
      commands: exec === -1 ? [] : [operands.slice(exec + 1)],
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
      commands: optionValues(words, ["--pre", "--hostname-bin"]).map((value) => [value]),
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
