// What a package manager's own words set or write before it runs anything (ADR-0761): options of
// a configuration key that runs code, and subcommands that write a package's scripts or its
// configuration though no word names the file. npm resolves both before it reads them, an option
// by nopt and a subcommand by its command list, so each is read by the name npm resolves it to,
// never by its spelling alone; and a word an expansion makes is read only once the shell has run,
// so it may be either, as may a word braces or a glob make. npm's own names here are those of npm
// 11.17.0.

import { patternMakesOption } from "./shell-path-words.js";

/**
 * A variable, a substitution, or the input `xargs` adds (`${xargs}`): the shell or `xargs` makes
 * the word, so Lervo cannot tell which option it is. Quotes do not keep it an operand: `"$O"` is the
 * one word `--script-shell=./s.sh` when `O` is.
 */
const EXPANSION = /[$`]/u;

/**
 * A package manager's configuration keys whose value is code it runs, or a file it reads more keys
 * or code from: npm's, pnpm's, and Yarn 1's, each with the shortest beginning of its name npm
 * 11.17.0 expands to it. npm takes each as `--key` or `--key=value` anywhere before `--`, pnpm as
 * `--config.key=value`, and both take any key from the environment too. pnpm 11.18.0 expands no
 * beginning, and npm has no `onload-script` or pnpm's or Yarn's keys, so those are whole. `negated`
 * holds for the keys whose type takes a string besides null, npm's and pnpm's `node-options` and
 * `script-shell`: nopt sets one of them to the value `--no-key` is given, by `=` or as the next
 * word, where it sets any other key to `false`, `"false"`, or nothing.
 */
const CODE_KEYS: readonly (readonly [key: string, shortest: string, negated?: true])[] = [
  ["node-options", "node-o", true],
  ["script-shell", "scr", true],
  ["shell", "she"],
  ["editor", "ed"],
  ["viewer", "vi"],
  ["browser", "br"],
  ["git", "git"],
  ["node-gyp", "node-g"],
  ["init-module", "init-m"],
  ["onload-script", "onload-script"],
  ["userconfig", "userc"],
  ["globalconfig", "globalc"],
  ["pnpmfile", "pnpmfile"],
  ["global-pnpmfile", "global-pnpmfile"],
  ["yarn-path", "yarn-path"],
  ["use-yarnrc", "use-yarnrc"],
];

/**
 * Whether `word` sets a key that runs code, read as nopt reads it: after one dash or more, up to
 * `=`, and by any beginning of the key's name from the shortest npm expands. No shorthand, run of
 * them, or other name of npm's begins so. Past `no-`, only a key that takes a string then sets one,
 * and only when given a value: by `=`, or as `next`, the word after it, which nopt takes unless it
 * looks like a shorthand. `npm login --no-browser` sets no code. Any case, and `_` for `-`, is read
 * as the key though npm does not fold them, since pnpm or Yarn may.
 */
function setsCodeKey(word: string, next: string | undefined): boolean {
  const option = /^-+([^=]+)(=?)/u.exec(word);
  if (option === null) return false;
  const name = option[1]!
    .toLowerCase()
    .replaceAll("_", "-")
    .replace(/^config\./u, "");
  const key = name.replace(/^(?:no-)+/u, "");
  const given = option[2] === "=" || (next !== undefined && !/^-[^-]/u.test(next));
  return CODE_KEYS.some(
    ([code, shortest, negated]) =>
      code.startsWith(key) && key.startsWith(shortest) && (key === name || (negated && given)),
  );
}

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
  ["config", "del"],
  ["config", "rm"],
  ["config", "edit"],
  ["config", "fix"],
  ["config", "unset"],
  ["set"],
  ["plugin", "import"],
];
/**
 * The first words of the subcommands above, and npm's alias `c` of `config` and `innit` of `init`,
 * each with the shortest beginning of it npm 11.17.0 takes for it: `npm conf` is `npm config`, but
 * `npm co` runs nothing and `npm in` installs. Bun's and Yarn's are whole.
 */
const SUBCOMMANDS: readonly (readonly [name: string, shortest: string, means: string])[] = [
  ["config", "con", "config"],
  ["c", "c", "config"],
  ["set", "set", "set"],
  ["pkg", "pk", "pkg"],
  ["init", "ini", "init"],
  ["innit", "inn", "init"],
  ["create", "cr", "create"],
  ["set-script", "set-script", "set-script"],
  ["pm", "pm", "pm"],
  ["plugin", "plugin", "plugin"],
];

/**
 * The subcommands above that `word` names, read as npm reads a command: camelCase as words joined
 * by `-`, then the name or its alias by any beginning from the shortest npm takes.
 */
function subcommandNames(word: string): string[] {
  const name = word.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
  return SUBCOMMANDS.filter(
    ([known, shortest]) => known.startsWith(name) && name.startsWith(shortest),
  ).map(([, , means]) => means);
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
 * What a package manager's own words, those after its name and before `--` or a command it runs,
 * set or write: options of a key that runs code, and words an expansion makes, which may be such
 * an option: `npm run build $O`, or of which braces or a glob may make one: `{--scr=./s.sh,}`; and
 * the files a subcommand writes though no word names them. The words after the subcommand's are
 * exact, as npm's `config` and `pkg` read them.
 */
export function packageConfiguration(own: readonly string[]): {
  readonly hidden: readonly string[];
  readonly writes: readonly string[];
} {
  const positions = subcommandPositions(own);
  const writes = (subcommands: readonly (readonly string[])[]): boolean =>
    subcommands.some(([first, ...then]) =>
      positions.some((at) => {
        if (!subcommandNames(own[at]!).includes(first!)) return false;
        let from = at + 1;
        for (const word of then) {
          from = own.indexOf(word, from) + 1;
          if (from === 0) return false;
        }
        return true;
      }),
    );
  return {
    hidden: own.filter(
      (word, at) =>
        EXPANSION.test(word) || patternMakesOption(word) || setsCodeKey(word, own[at + 1]),
    ),
    writes: [
      ...(writes(WRITES_PACKAGE) ? ["package.json"] : []),
      ...(writes(WRITES_CONFIGURATION) ? [".npmrc", ".yarnrc", ".yarnrc.yml"] : []),
    ],
  };
}
