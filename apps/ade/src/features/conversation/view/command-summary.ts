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
  const mark = /['"|<>\s]/gu;
  let current = "";
  let start = 0;
  for (let at = mark.exec(segment); at !== null; at = mark.exec(segment)) {
    current += segment.slice(start, at.index);
    start = mark.lastIndex;
    const [character] = at;
    if (character === "'" || character === '"') {
      const closed = segment.indexOf(character, start);
      const end = closed === -1 ? segment.length : closed;
      current += `\u0000${segment.slice(start, end)}`;
      start = Math.min(end + 1, segment.length);
      mark.lastIndex = start;
      continue;
    }
    if (current.length > 0) found.push(current);
    if (character === "|" || character === ">" || character === "<") return found;
    current = "";
  }
  current += segment.slice(start);
  if (current.length > 0) found.push(current);
  return found;
}

/**
 * The parts of a command line that `&&`, `||`, and `;` separate, outside quotes, each cut from the
 * line only when it is asked for: the first or second part names most lines, however long a script
 * follows it, and a room opens with hundreds of them (pli_6e4f7888).
 */
function* segments(command: string): Generator<string> {
  const mark = /['";\n]|&&|\|\|/gu;
  let start = 0;
  for (let at = mark.exec(command); at !== null; at = mark.exec(command)) {
    const [found] = at;
    if (found === "'" || found === '"') {
      const closed = command.indexOf(found, mark.lastIndex);
      if (closed === -1) break;
      mark.lastIndex = closed + 1;
      continue;
    }
    const part = command.slice(start, at.index).trim();
    if (part.length > 0) yield part;
    start = mark.lastIndex;
  }
  const last = command.slice(start).trim();
  if (last.length > 0) yield last;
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
