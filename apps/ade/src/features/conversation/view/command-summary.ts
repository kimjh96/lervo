/**
 * What a shell command's tool line says while it is closed: the program and its subcommand, such
 * as `git status` for `cd /repo && git status --short | head` (owner, 2026-11-29: the raw command
 * beside Bash read as clutter). The line opens to the exact command.
 */

/** Programs whose commands group subcommands two deep, such as `gh pr view`. */
const GROUPED = new Set(["gh", "lervo", "docker", "kubectl", "az", "gcloud"]);

/** Words that only prefix the command that follows them. */
const PREFIXES = new Set(["sudo", "env", "time", "nice", "nohup", "command", "exec"]);

/** A subcommand word: no path, no value, no quote, not a number. */
const WORD = /^[a-z][\w:.-]*$/iu;

/** The command's words up to its first pipe or redirection, quotes kept whole, quotes removed. */
function words(segment: string): string[] {
  const found: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const character of segment) {
    if (quote !== null) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += "\u0000";
      continue;
    }
    if (character === "|" || character === ">" || character === "<") break;
    if (/\s/u.test(character)) {
      if (current.length > 0) found.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current.length > 0) found.push(current);
  return found;
}

/** The parts of a command line that `&&`, `||`, and `;` separate, outside quotes. */
function segments(command: string): string[] {
  const found: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? "";
    if (quote !== null) {
      if (character === quote) quote = null;
      current += character;
      continue;
    }
    if (character === "'" || character === '"') quote = character;
    const pair = command.slice(index, index + 2);
    if (pair === "&&" || pair === "||" || character === ";" || character === "\n") {
      found.push(current);
      current = "";
      if (pair === "&&" || pair === "||") index += 1;
      continue;
    }
    current += character;
  }
  found.push(current);
  return found.map((part) => part.trim()).filter((part) => part.length > 0);
}

/**
 * The program and its first subcommand, or two for programs that group them, from the first part
 * of the line that is not a `cd` or a variable assignment. Null when the line names no program,
 * so the caller shows the command itself.
 */
export function commandSummary(command: string): string | null {
  for (const segment of segments(command)) {
    const parts = words(segment).filter((word) => !/^[A-Za-z_]\w*=/u.test(word));
    while (parts.length > 0 && PREFIXES.has(parts[0] ?? "")) parts.shift();
    // A quoted program, such as "$HOME/bin/tool", names itself by its file name.
    const program = parts[0]?.replaceAll("\u0000", "").split("/").at(-1);
    if (program === undefined || program === "cd" || program.length === 0) continue;
    const depth = GROUPED.has(program) ? 2 : 1;
    const subcommands: string[] = [];
    for (const word of parts.slice(1)) {
      if (subcommands.length === depth) break;
      if (word.startsWith("-")) {
        if (subcommands.length > 0) break;
        continue;
      }
      if (!WORD.test(word)) {
        // A flag's value or a path before the subcommand, as in `git -C /repo log`.
        if (subcommands.length > 0) break;
        continue;
      }
      subcommands.push(word);
    }
    return [program, ...subcommands].join(" ");
  }
  return null;
}
