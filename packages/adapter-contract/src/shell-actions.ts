// What a shell statement does for knowledge delivery, the same for every provider whose session
// runs POSIX shell commands: the command's own words, and the consequential action it runs.
import type { KnowledgeToolCall } from "./knowledge-delivery-reading.js";

/**
 * A statement's command and its words, without leading variable assignments or redirections:
 * a redirection's file is written or fed in, never an operand the command reads.
 */
export function shellCommandWords(statement: readonly string[]): string[] {
  const words: string[] = [];
  for (let at = 0; at < statement.length; at += 1) {
    const redirect = /^\d*(?:&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<)(.*)$/u.exec(statement[at]!);
    if (redirect === null) words.push(statement[at]!);
    else if (redirect[1] === "") at += 1;
  }
  let first = 0;
  while (first < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[first]!)) first += 1;
  return words.slice(first);
}

/** `git`'s global options whose value is the next word. */
const TAKES_VALUE = new Set(["-C", "-c", "--config-env", "--git-dir", "--work-tree"]);

/**
 * `git`'s subcommand after its global options, such as `-C <dir>` and `-c <name>=<value>`, and
 * where it stands in the words.
 */
function gitSubcommand(words: readonly string[]): { name: string; at: number } | undefined {
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-")) return { name: word, at };
  }
  return undefined;
}

/** A global option's value that sets `core.hooksPath`, whose key Git reads in any case. */
const HOOKS_PATH = /^core\.hookspath=/iu;

/**
 * Whether a `git push` tells Git to run no hook (ADR-0704): `--no-verify`, or an abbreviation Git
 * takes for it, when no later `--verify` turns it back on, or a global `-c core.hooksPath=<dir>`
 * or `--config-env` of it that points Git at other hooks. Words after `--` are refspecs, and
 * `--no-ver` and shorter are ambiguous with `--no-verbose`, so Git refuses them.
 */
function pushSkipsHooks(words: readonly string[], subcommandAt: number): boolean {
  for (let at = 1; at < subcommandAt; at += 1) {
    const word = words[at]!;
    const setting =
      word === "-c" || word === "--config-env"
        ? words[at + 1]!
        : word.startsWith("--config-env=")
          ? word.slice("--config-env=".length)
          : null;
    if (setting !== null && HOOKS_PATH.test(setting)) return true;
    if (TAKES_VALUE.has(word)) at += 1;
  }
  let skips = false;
  for (const word of words.slice(subcommandAt + 1)) {
    if (word === "--") break;
    if (/^--no-veri(?:f|fy)?$/u.test(word)) skips = true;
    else if (/^--veri(?:f|fy)?$/u.test(word)) skips = false;
  }
  return skips;
}

/** `gh pr merge`'s options whose value is the next word. */
const MERGE_TAKES_VALUE = new Set([
  "-b",
  "--body",
  "-F",
  "--body-file",
  "-t",
  "--subject",
  "-A",
  "--author-email",
  "--match-head-commit",
  "-R",
  "--repo",
]);

/**
 * What a `gh pr merge` names (ADR-0712): the pull request number, given as `123`, `#123`, or a
 * pull request URL, and the repository `--repo` or `-R` names, as written. A branch name, or no
 * argument, names no number. Whether the repository is the checkout's is for the caller to judge.
 */
function mergeTarget(words: readonly string[]): { pullRequest?: number; repository?: string } {
  let repository: string | undefined;
  let named: string | undefined;
  for (let at = 3; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-R" || word === "--repo") repository = words[at + 1];
    else if (word.startsWith("--repo=")) repository = word.slice("--repo=".length);
    if (MERGE_TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-") && named === undefined) named = word;
  }
  const number =
    /^#?(\d{1,9})$/u.exec(named ?? "") ?? /\/pull\/(\d{1,9})(?:[/?#]|$)/u.exec(named ?? "");
  return {
    ...(number === null ? {} : { pullRequest: Number(number[1]) }),
    ...(repository === undefined ? {} : { repository }),
  };
}

/** The consequential action a statement runs: `git commit`, `git push`, `gh pr merge`, a claim. */
export function shellConsequentialAction(
  words: readonly string[],
): Extract<KnowledgeToolCall, { kind: "action" }> | null {
  const [command, first, second] = words;
  if (command === "git") {
    const subcommand = gitSubcommand(words);
    if (subcommand?.name === "commit") return { kind: "action", action: "commit" };
    if (subcommand?.name === "push")
      return pushSkipsHooks(words, subcommand.at)
        ? { kind: "action", action: "push", hooksSkipped: true }
        : { kind: "action", action: "push" };
  }
  if (command === "gh" && first === "pr" && second === "merge")
    return { kind: "action", action: "merge", ...mergeTarget(words) };
  if (command === "lervo" && first === "assignment" && second === "claim")
    return { kind: "action", action: "claim" };
  return null;
}
