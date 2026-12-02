/**
 * The simple commands of one shell command line, read the way event resume needs them (ADR-0695
 * part 2): exactly, or not at all. A word is split and unquoted as the shell would, a word whose
 * value depends on an expansion is marked `dynamic`, redirection targets are not words, and the
 * bodies of here-documents and command substitutions are skipped, so a `gh pr merge` written in a
 * comment's body is never read as one. Anything this reader cannot follow, such as an unclosed
 * quote, makes the whole line unreadable instead of guessed.
 */

/** One word of a simple command, with quotes removed. */
export interface ShellWord {
  readonly text: string;
  /** Its value depends on a parameter, command, or arithmetic expansion. */
  readonly dynamic: boolean;
}

/** What ends a simple command: an operator, a newline, or the end of the line (empty). */
export type ShellCommandEnd = "&&" | "||" | "|" | "&" | ";" | "\n" | "";

/** One simple command, and what ends it, past any `)` that closes its group. */
export interface ShellListedCommand {
  readonly words: ShellWord[];
  readonly end: ShellCommandEnd;
}

/** The longest command line read; a longer one is unreadable. */
const READ_LIMIT = 64 * 1024;

class Unreadable extends Error {}

interface Cursor {
  at: number;
}

interface HereDocument {
  readonly delimiter: string;
  readonly tabs: boolean;
}

const NAME_START = /[A-Za-z_]/u;
const NAME_CHARACTER = /[A-Za-z0-9_]/u;
const SPECIAL_PARAMETER = /[0-9@*#?$!-]/u;
/** A redirection operator other than a here-document, longest first. */
const REDIRECTION = /^(?:&>>|&>|>>|>\||>&|<&|<>|>|<)/u;

/**
 * The simple commands of `command` in order, each as its words, or null when the line cannot be
 * read exactly. Commands inside `$(...)`, backticks, and process substitutions are not returned:
 * their output becomes a word, and the word is `dynamic`.
 */
export function shellSimpleCommands(command: string): ShellWord[][] | null {
  return shellListedCommands(command)?.map((listed) => listed.words) ?? null;
}

/** The same commands, each with what ends it, so a reader can tell which had to succeed. */
export function shellListedCommands(command: string): ShellListedCommand[] | null {
  if (command.length > READ_LIMIT) return null;
  try {
    return readList(command, { at: 0 }, false);
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}

/** Reads commands up to the end, or, when `nested`, up to the `)` that closes a substitution. */
function readList(source: string, cursor: Cursor, nested: boolean): ShellListedCommand[] {
  const commands: ShellListedCommand[] = [];
  /** Whether the last command is ended only by the `)` that closes its group, so far. */
  let grouped = false;
  let words: ShellWord[] = [];
  let text = "";
  let dynamic = false;
  let started = false;
  let redirect: "target" | HereDocument["tabs"] | null = null;
  let pending: HereDocument[] = [];
  let depth = 0;
  const endWord = () => {
    if (!started) return;
    if (redirect === null) words.push({ text, dynamic });
    else if (redirect !== "target") pending.push({ delimiter: text, tabs: redirect });
    redirect = null;
    text = "";
    dynamic = false;
    started = false;
  };
  const endCommand = (end: ShellCommandEnd, closesGroup = false) => {
    endWord();
    if (redirect !== null) throw new Unreadable();
    const last = commands.at(-1);
    if (words.length > 0) commands.push({ words, end });
    else if (grouped && last !== undefined) commands[commands.length - 1] = { ...last, end };
    grouped = closesGroup;
    words = [];
  };
  const append = (value: string, expanded = false) => {
    text += value;
    dynamic ||= expanded;
    started = true;
  };
  while (cursor.at < source.length) {
    const char = source[cursor.at]!;
    if (char === " " || char === "\t") {
      endWord();
      cursor.at += 1;
    } else if (char === "\n") {
      endCommand("\n");
      cursor.at += 1;
      skipHereDocuments(source, cursor, pending);
      pending = [];
    } else if (char === "\\") {
      const next = source[cursor.at + 1];
      if (next === undefined) throw new Unreadable();
      if (next !== "\n") append(next);
      cursor.at += 2;
    } else if (char === "'") {
      const close = source.indexOf("'", cursor.at + 1);
      if (close === -1) throw new Unreadable();
      append(source.slice(cursor.at + 1, close));
      cursor.at = close + 1;
    } else if (char === '"') {
      const quoted = readDoubleQuoted(source, cursor);
      append(quoted.text, quoted.dynamic);
    } else if (char === "$") {
      const expansion = readDollar(source, cursor);
      append(expansion.text, expansion.dynamic);
    } else if (char === "`") {
      skipBackticks(source, cursor);
      append("", true);
    } else if (char === "#" && !started) {
      const newline = source.indexOf("\n", cursor.at);
      cursor.at = newline === -1 ? source.length : newline;
    } else if (char === "<" || char === ">" || (char === "&" && source[cursor.at + 1] === ">")) {
      if ((char === "<" || char === ">") && source[cursor.at + 1] === "(") {
        // A process substitution is a word whose value is a file the shell makes.
        cursor.at += 2;
        readList(source, cursor, true);
        append("", true);
        continue;
      }
      // A descriptor such as the `2` of `2>&1` belongs to the operator, not to the command.
      if (started && !dynamic && /^\d+$/u.test(text)) {
        text = "";
        started = false;
      } else endWord();
      if (redirect !== null) throw new Unreadable();
      if (source.startsWith("<<<", cursor.at)) {
        cursor.at += 3;
        redirect = "target";
      } else if (source.startsWith("<<", cursor.at)) {
        const tabs = source[cursor.at + 2] === "-";
        cursor.at += tabs ? 3 : 2;
        redirect = tabs;
      } else {
        cursor.at += REDIRECTION.exec(source.slice(cursor.at, cursor.at + 3))![0].length;
        redirect = "target";
      }
    } else if (char === ";" || char === "&" || char === "|") {
      const next = source[cursor.at + 1];
      const doubled = next === char && char !== ";";
      endCommand(doubled ? (char === "&" ? "&&" : "||") : char);
      cursor.at += next === char || (char === "|" && next === "&") ? 2 : 1;
    } else if (char === "(") {
      endCommand("");
      depth += 1;
      cursor.at += 1;
    } else if (char === ")") {
      endCommand("", true);
      cursor.at += 1;
      if (depth > 0) depth -= 1;
      else if (nested) {
        if (pending.length > 0) throw new Unreadable();
        return commands;
      } else throw new Unreadable();
    } else {
      append(char);
      cursor.at += 1;
    }
  }
  endCommand("");
  if (nested || depth > 0 || pending.length > 0) throw new Unreadable();
  return commands;
}

/**
 * Moves past the bodies the line just ended opened: each runs to the line that is exactly its
 * delimiter, after leading tabs for `<<-`. A body that never closes makes the line unreadable.
 */
function skipHereDocuments(source: string, cursor: Cursor, pending: readonly HereDocument[]): void {
  for (const { delimiter, tabs } of pending) {
    for (;;) {
      if (cursor.at >= source.length) throw new Unreadable();
      const end = source.indexOf("\n", cursor.at);
      const line = source.slice(cursor.at, end === -1 ? source.length : end);
      cursor.at = end === -1 ? source.length : end + 1;
      if ((tabs ? line.replace(/^\t+/u, "") : line) === delimiter) break;
    }
  }
}

/** A double-quoted string from its opening quote; expansions in it make it dynamic. */
function readDoubleQuoted(source: string, cursor: Cursor): ShellWord {
  let text = "";
  let dynamic = false;
  cursor.at += 1;
  while (cursor.at < source.length) {
    const char = source[cursor.at]!;
    if (char === '"') {
      cursor.at += 1;
      return { text, dynamic };
    }
    if (char === "\\") {
      const next = source[cursor.at + 1];
      if (next === undefined) break;
      if (next !== "\n") text += '$`"\\'.includes(next) ? next : `\\${next}`;
      cursor.at += 2;
    } else if (char === "$") {
      const expansion = readDollar(source, cursor);
      text += expansion.text;
      dynamic ||= expansion.dynamic;
    } else if (char === "`") {
      skipBackticks(source, cursor);
      dynamic = true;
    } else {
      text += char;
      cursor.at += 1;
    }
  }
  throw new Unreadable();
}

/**
 * A `$` and what it expands: a command or arithmetic substitution, a braced or plain parameter,
 * or ANSI-C quoting. A `$` that starts none of these is itself.
 */
function readDollar(source: string, cursor: Cursor): ShellWord {
  const next = source[cursor.at + 1];
  if (next === "(") {
    cursor.at += 2;
    readList(source, cursor, true);
    return { text: "", dynamic: true };
  }
  if (next === "{") {
    let depth = 0;
    for (let at = cursor.at + 1; at < source.length; at += 1) {
      if (source[at] === "{") depth += 1;
      else if (source[at] === "}" && --depth === 0) {
        cursor.at = at + 1;
        return { text: "", dynamic: true };
      }
    }
    throw new Unreadable();
  }
  if (next === "'") {
    let at = cursor.at + 2;
    while (at < source.length && source[at] !== "'") at += source[at] === "\\" ? 2 : 1;
    if (at >= source.length) throw new Unreadable();
    cursor.at = at + 1;
    return { text: "", dynamic: true };
  }
  if (next !== undefined && NAME_START.test(next)) {
    let at = cursor.at + 2;
    while (at < source.length && NAME_CHARACTER.test(source[at]!)) at += 1;
    cursor.at = at;
    return { text: "", dynamic: true };
  }
  if (next !== undefined && SPECIAL_PARAMETER.test(next)) {
    cursor.at += 2;
    return { text: "", dynamic: true };
  }
  cursor.at += 1;
  return { text: "$", dynamic: false };
}

/** Moves past a backtick substitution from its opening backtick. */
function skipBackticks(source: string, cursor: Cursor): void {
  let at = cursor.at + 1;
  while (at < source.length && source[at] !== "`") at += source[at] === "\\" ? 2 : 1;
  if (at >= source.length) throw new Unreadable();
  cursor.at = at + 1;
}
