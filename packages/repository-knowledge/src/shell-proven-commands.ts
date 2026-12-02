/**
 * Which commands of a shell line ran and succeeded, when all that is known is that the line did.
 * A line shows its last command's status, so a command is proven when its failure would have
 * failed the line: only `&&` follows it, or the shell was told to stop at a failure. What cannot
 * be shown is not proven.
 */
import type { ShellListedCommand } from "./shell-simple-commands.js";

/** Words that start a command the line may skip or repeat, whatever `set -e` says. */
const STRUCTURE = new Set(
  "if then elif else fi for while until do done case esac select function { } !".split(" "),
);

/** Whether `commands` turn on `option`, as a letter of `set -eu` or by its name. */
function sets(
  commands: readonly ShellListedCommand[],
  letter: string | null,
  option: string,
): boolean {
  // Only a first command sets it for the whole line.
  const words = commands[0]?.words ?? [];
  if (words[0]?.text !== "set") return false;
  return words
    .slice(1)
    .some(
      ({ text }) =>
        text === option || (letter !== null && /^-[a-zA-Z]+$/u.test(text) && text.includes(letter)),
    );
}

/** The places in `commands` of those the line's success proves. */
export function provenCommands(commands: readonly ShellListedCommand[]): ReadonlySet<number> {
  const structured = commands.some(({ words }) => STRUCTURE.has(words[0]?.text ?? ""));
  const errexit = !structured && sets(commands, "e", "errexit");
  const pipefail = sets(commands, null, "pipefail");
  const proves = (index: number): boolean => {
    const before = commands[index - 1]?.end;
    // After `||` the command may not have run at all.
    if (before === "||") return false;
    let joined = before === "&&";
    for (let at = index; at < commands.length; at += 1) {
      const { end } = commands[at]!;
      if (end === "||" || end === "&") return false;
      if (at === commands.length - 1) return true;
      if (end === "|" && !pipefail) return false;
      if (end === "&&") joined = true;
      // `set -e` stops at a failed command, but not at one that `&&` joins to the next.
      else if (end !== "|") return errexit && !joined;
    }
    return true;
  };
  return new Set([...commands.keys()].filter(proves));
}
