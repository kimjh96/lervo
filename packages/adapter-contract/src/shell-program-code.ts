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
  /** Files it writes by a fixed name though no word names them: `npm pkg set` writes package.json. */
  readonly writes: readonly string[];
  /**
   * Options that set code Lervo does not read, whatever their value, as a package manager's
   * `--node-options`: each is the call's own code, as the same key set in the environment is.
   */
  readonly hidden: readonly string[];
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
  writes: [],
  hidden: [],
  interpreter: null,
};

const MAKEFILES = ["Makefile", "makefile", "GNUmakefile"].map((name) => ({ name, path: false }));
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
/** Programs that run a package's command with the words after their options: `npx x`. */
const PACKAGE_RUNNERS = new Set(["npx", "pnpx", "bunx"]);
/** A package manager's subcommands that run a command, as a runner does: `pnpm exec node …`. */
const RUNS_COMMAND = new Set(["exec", "x", "dlx"]);
/**
 * Files a JavaScript runtime or package manager reads by a fixed name, each able to make it run
 * code: a package's scripts, which `node --run` runs too, `.npmrc`'s `node-options`, a pnpmfile,
 * Yarn's `yarnPath`, Bun's preload and the env file it loads, and Node's and Deno's configuration.
 */
const JAVASCRIPT_CONFIGURATION = [
  "package.json",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pnpmfile.cjs",
  "pnpm-workspace.yaml",
  "bunfig.toml",
  ".env",
  "node.config.json",
  "deno.json",
  "deno.jsonc",
].map((name) => ({ name, path: false }));
const JAVASCRIPT_RUNTIMES = new Set(["node", "nodejs", "deno"]);
/**
 * A package manager's configuration keys whose value is code it runs, or a file it reads more keys
 * or code from: npm's, pnpm's, and Yarn 1's. npm takes each as `--key` or `--key=value` anywhere
 * before `--`, pnpm as `--config.key=value`, and both take any key from the environment too.
 */
const CODE_KEYS = new Set([
  "node-options",
  "script-shell",
  "shell",
  "editor",
  "viewer",
  "browser",
  "git",
  "node-gyp",
  "init-module",
  "onload-script",
  "userconfig",
  "globalconfig",
  "pnpmfile",
  "global-pnpmfile",
  "yarn-path",
  "use-yarnrc",
]);
/** Subcommands that write a package's scripts, each word after the one before it: `pkg set`. */
const WRITES_PACKAGE = [
  ["pkg", "set"],
  ["pkg", "delete"],
  ["pkg", "fix"],
  ["pm", "pkg", "set"],
  ["pm", "pkg", "delete"],
  ["pm", "pkg", "fix"],
  ["set-script"],
  ["init"],
  ["create"],
];
/** Subcommands that write the configuration of the directory they run in: `config set`. */
const WRITES_CONFIGURATION = [
  ["config", "set"],
  ["config", "delete"],
  ["config", "edit"],
  ["config", "rm"],
  ["config", "unset"],
  ["set"],
  ["plugin", "import"],
];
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
 * The command a package runner, or a package manager's `exec`, `x`, or `dlx`, runs: the words
 * from its first operand past `-p`'s package; or, with `-c`, `--call`, or `--shell-mode`, the
 * words after it as shell text. Yarn's `node` runs Node with the rest.
 */
function packageRun(
  words: readonly string[],
): Pick<ProgramCode, "commands" | "scripts"> & { readonly at: number } {
  const subcommand = words.findIndex((word, at) => at > 0 && !word.startsWith("-"));
  const program = words[0]!;
  if (program === "yarn" && words[subcommand] === "node")
    return { commands: [words.slice(subcommand)], scripts: [], at: subcommand };
  const from = PACKAGE_RUNNERS.has(program)
    ? 1
    : RUNS_COMMAND.has(words[subcommand] ?? "")
      ? subcommand + 1
      : words.length;
  for (let at = from; at < words.length; at += 1) {
    const word = words[at]!;
    const shell = /^(?:-c|--call|--shell-mode)(?:=(.*))?$/u.exec(word);
    if (shell !== null)
      return {
        commands: [],
        scripts: [...(shell[1] === undefined ? [] : [shell[1]]), ...words.slice(at + 1)],
        at,
      };
    if (!word.startsWith("-")) return { commands: [words.slice(at)], scripts: [], at };
    if (word === "-p" || word === "--package") at += 1;
  }
  return { commands: [], scripts: [], at: words.length };
}

/** The configuration key `word` sets as an option, read as npm and pnpm read it, or null. */
function configurationKey(word: string): string | null {
  const key = /^--([^=]+)/u.exec(word)?.[1];
  return key === undefined
    ? null
    : key
        .toLowerCase()
        .replaceAll("_", "-")
        .replace(/^config\./u, "");
}

/**
 * Where a package manager's subcommand may be among its own words: the first operand, and each
 * later one while the word before is an option written without `=`, whose value it may be, as
 * `warn` is in `npm --loglevel warn pkg set …`.
 */
function subcommandPositions(own: readonly string[]): number[] {
  const positions: number[] = [];
  for (let at = 0; at < own.length; at += 1) {
    if (own[at]!.startsWith("-")) continue;
    positions.push(at);
    if (!/^-[^=]*$/u.test(own[at - 1] ?? "")) break;
  }
  return positions;
}

/**
 * What a package manager's own words, those before `--` and before a command it runs, set or
 * write: options of a key that runs code, and the files a subcommand writes though no word names
 * them.
 */
function packageConfiguration(words: readonly string[]): Pick<ProgramCode, "hidden" | "writes"> {
  const run = packageRun(words);
  const end = words.indexOf("--");
  const own = words.slice(1, end === -1 ? run.at : Math.min(end, run.at));
  const positions = subcommandPositions(own);
  const writes = (subcommands: readonly (readonly string[])[]): boolean =>
    subcommands.some(([first, ...then]) =>
      positions.some((at) => {
        if (own[at] !== first) return false;
        let from = at + 1;
        for (const word of then) {
          from = own.indexOf(word, from) + 1;
          if (from === 0) return false;
        }
        return true;
      }),
    );
  return {
    hidden: own.filter((word) => CODE_KEYS.has(configurationKey(word) ?? "")),
    writes: [
      ...(writes(WRITES_PACKAGE) ? ["package.json"] : []),
      ...(writes(WRITES_CONFIGURATION) ? [".npmrc", ".yarnrc", ".yarnrc.yml"] : []),
    ],
  };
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
  if (program === undefined) return null;
  if (PACKAGE_MANAGERS.has(program) || PACKAGE_RUNNERS.has(program))
    return {
      ...NONE,
      commands: packageRun(words).commands,
      scripts: packageRun(words).scripts,
      ...packageConfiguration(words),
      fixed: JAVASCRIPT_CONFIGURATION,
    };
  return JAVASCRIPT_RUNTIMES.has(program) ? { ...NONE, fixed: JAVASCRIPT_CONFIGURATION } : null;
}
