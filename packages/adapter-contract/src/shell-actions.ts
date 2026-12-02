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

/** `git`'s subcommand after its global options, such as `-C <dir>` and `-c <name>=<value>`. */
function gitSubcommand(words: readonly string[]): string | undefined {
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-C" || word === "-c" || word === "--git-dir" || word === "--work-tree") at += 1;
    else if (!word.startsWith("-")) return word;
  }
  return undefined;
}

/** The consequential action a statement runs: `git commit`, `git push`, `gh pr merge`, a claim. */
export function shellConsequentialAction(
  words: readonly string[],
): Extract<KnowledgeToolCall, { kind: "action" }> | null {
  const [command, first, second] = words;
  if (command === "git") {
    const subcommand = gitSubcommand(words);
    if (subcommand === "commit") return { kind: "action", action: "commit" };
    if (subcommand === "push") return { kind: "action", action: "push" };
  }
  if (command === "gh" && first === "pr" && second === "merge")
    return { kind: "action", action: "merge" };
  if (command === "lervo" && first === "assignment" && second === "claim")
    return { kind: "action", action: "claim" };
  return null;
}
