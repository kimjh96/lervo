// Which shell commands are heavy checks (ADR-0717): a package manager's build, check, lint, test,
// or type-check script; tsc, vitest, jest, or eslint; and a cargo or go build or test. The hook
// judges each statement by its words alone and never guesses from names it does not list.
import { shellCommandWords, shellStatements } from "@lervo/adapter-contract/shell";

export type HeavyCheckShape = "package_script" | "heavy_tool" | "compiler_build";

const HEAVY_SCRIPTS = new Set(["build", "check", "lint", "test", "typecheck"]);
const HEAVY_TOOLS = new Set(["tsc", "vitest", "jest", "eslint"]);
const COMPILER_BUILDS: Readonly<Record<string, ReadonlySet<string>>> = {
  cargo: new Set(["build", "test", "check", "clippy"]),
  go: new Set(["build", "test"]),
};
/** Each package manager's options whose value is the next word, unless attached with `=`. */
const VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  pnpm: new Set(["--filter", "-F", "-C", "--dir", "--reporter", "--workspace-concurrency"]),
  npm: new Set(["-w", "--workspace", "--prefix", "-C"]),
  yarn: new Set(["--cwd"]),
  bun: new Set(["--cwd", "--filter", "-F"]),
};
const RUN_SUBCOMMANDS = new Set(["run", "run-script", "rum", "urn"]);
const EXEC_SUBCOMMANDS = new Set(["exec", "dlx", "x"]);
const NPM_TEST_ALIASES = new Set(["test", "t", "tst"]);
const VERSION_OR_HELP = new Set(["--version", "-v", "--help", "-h"]);
const WATCH_OPTIONS = new Set(["--watch", "-w", "--watchAll"]);

const basename = (word: string) => word.slice(word.lastIndexOf("/") + 1);
/** A package name without its version, as `npx vitest@2` names `vitest`. */
const withoutVersion = (word: string) => word.replace(/(.)@.*$/u, "$1");

/** The index of the first word at or after `from` that is not an option or an option's value. */
function firstOperand(
  words: readonly string[],
  from: number,
  valueOptions: ReadonlySet<string>,
): number {
  for (let at = from; at < words.length; at += 1) {
    const word = words[at]!;
    if (!word.startsWith("-")) return at;
    if (valueOptions.has(word)) at += 1;
  }
  return words.length;
}

/** Whether a tool's arguments ask for a watch run, a version, or help instead of one check. */
function toolExcluded(tool: string, rest: readonly string[]): boolean {
  if (rest.some((word) => WATCH_OPTIONS.has(word) || VERSION_OR_HELP.has(word))) return true;
  return tool === "vitest" && (rest[0] === "watch" || rest[0] === "dev");
}

function toolShape(tool: string, rest: readonly string[]): HeavyCheckShape | null {
  return HEAVY_TOOLS.has(tool) && !toolExcluded(tool, rest) ? "heavy_tool" : null;
}

/**
 * A script is heavy when its name, before its first `:` or after its last, is a listed one, as in
 * `test:unit`, `lint:fix`, and `quality:check`.
 */
function scriptShape(script: string, rest: readonly string[]): HeavyCheckShape | null {
  if (script.includes("watch") || rest.some((word) => word === "--watch")) return null;
  const parts = script.split(":");
  return HEAVY_SCRIPTS.has(parts[0]!) || HEAVY_SCRIPTS.has(parts.at(-1)!) ? "package_script" : null;
}

/** What a package manager's statement runs: one of its scripts, or a tool it executes. */
function packageManagerShape(manager: string, words: readonly string[]): HeavyCheckShape | null {
  const options = VALUE_OPTIONS[manager]!;
  let at = firstOperand(words, 1, options);
  if (manager === "yarn" && words[at] === "workspace") at = firstOperand(words, at + 2, options);
  const subcommand = words[at];
  if (subcommand === undefined) return null;
  const operandAfter = () => firstOperand(words, at + 1, options);
  if (RUN_SUBCOMMANDS.has(subcommand)) {
    const script = operandAfter();
    return words[script] === undefined ? null : scriptShape(words[script], words.slice(script + 1));
  }
  if (EXEC_SUBCOMMANDS.has(subcommand) && manager !== "yarn") {
    const tool = operandAfter();
    return words[tool] === undefined
      ? null
      : toolShape(withoutVersion(basename(words[tool])), words.slice(tool + 1));
  }
  const rest = words.slice(at + 1);
  if (manager === "bun" && subcommand === "test")
    return toolExcluded("bun", rest) ? null : "heavy_tool";
  if (manager === "npm") return NPM_TEST_ALIASES.has(subcommand) ? scriptShape("test", rest) : null;
  if (HEAVY_TOOLS.has(subcommand)) return toolShape(subcommand, rest);
  return scriptShape(subcommand, rest);
}

/** The heavy-check shape of one statement's command words, or null. */
function statementShape(words: readonly string[]): HeavyCheckShape | null {
  const command = words[0];
  if (command === undefined) return null;
  const name = basename(command);
  if (name in VALUE_OPTIONS) return packageManagerShape(name, words);
  if (name === "npx" || name === "bunx") {
    const tool = firstOperand(words, 1, new Set(["-p", "--package"]));
    return words[tool] === undefined
      ? null
      : toolShape(withoutVersion(basename(words[tool])), words.slice(tool + 1));
  }
  const builds = COMPILER_BUILDS[name];
  if (builds !== undefined) {
    const rest = words.slice(1).filter((word) => !word.startsWith("+"));
    const subcommand = rest.find((word) => !word.startsWith("-"));
    if (subcommand === undefined || rest.some((word) => VERSION_OR_HELP.has(word))) return null;
    return builds.has(subcommand) ? "compiler_build" : null;
  }
  return toolShape(name, words.slice(1));
}

/** The first heavy-check shape among a shell command's statements, or null when none is heavy. */
export function heavyCheckShape(command: string): HeavyCheckShape | null {
  for (const statement of shellStatements(command)) {
    const shape = statementShape(shellCommandWords(statement.words));
    if (shape !== null) return shape;
  }
  return null;
}
