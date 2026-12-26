// The statements of a shell command a provider session runs, as claims and knowledge delivery
// read them: split at shell operators outside quotes, with here-document bodies kept apart, and
// with which words and bodies the shell may make other than they are written (ADR-0761).

import { shellPatterned } from "./shell-path-words.js";

/**
 * The words of one shell statement, with quotes removed, and the bodies of the here-documents it
 * opens, in order: text it feeds in, never words of its own.
 */
export type Words = {
  readonly words: readonly string[];
  /**
   * Whether the shell may make each word, by place, other than it is written: by an expansion
   * outside single quotes, `$x`, `${x}`, `$(…)`, a backtick, `<(…)`, or `$'…'`, whose escapes
   * Lervo does not decode; by braces or a glob outside quotes; or by zsh's `=name` at the word's
   * start, the path of the command `name`. `'$x'` and `"\$x"` are the text
   * `$x`, and `"$x"` is what `x` holds.
   */
  readonly expanded: readonly boolean[];
  readonly bodies?: readonly string[];
  /**
   * Whether the shell expands each body, by place: its delimiter has no quote, and the body an
   * expansion, as `$x` or a backtick not after `\`.
   */
  readonly expandedBodies?: readonly boolean[];
  /** How many subshells the statement opens before its command; absent for none. */
  readonly opened?: number;
  /**
   * For each subshell that closes in the statement, how many of its words come before the `)`:
   * `(ls) > a` closes one after its first word. Absent for none. A `)` alone on its line belongs
   * to the statement before it.
   */
  readonly closed?: readonly number[];
};

/** A statement as it is read, with whether each word holds a quote or a `\`. */
type Scanned = Words & { readonly quoted: readonly boolean[] };

/**
 * The here-document delimiters a line's statements open, in order: `<<EOF`, `<< 'EOF'`, and
 * `<<-EOF`, whose body may indent its lines with tabs. `<<<` is a here-string and opens none.
 */
function hereDocuments(line: readonly Scanned[]): HereDocument[] {
  const opened: HereDocument[] = [];
  line.forEach(({ words, quoted }, statement) =>
    words.forEach((word, at) => {
      const operator = /^<<(?!<)(-?)(.*)$/u.exec(word);
      if (operator === null) return;
      const joined = operator[2] !== "";
      const delimiter = joined ? operator[2]! : words[at + 1];
      // A quote anywhere in the delimiter keeps the body as written: `<<'EOF'`, `<<E"OF"`.
      const expands = !(joined ? quoted[at] : quoted[at + 1]);
      if (delimiter !== undefined && delimiter !== "")
        opened.push({ delimiter, tabs: operator[1] === "-", statement, expands });
    }),
  );
  return opened;
}

/**
 * A here-document a line opens, which of the line's statements opened it, and whether its body is
 * expanded, as it is when its delimiter has no quote.
 */
type HereDocument = { delimiter: string; tabs: boolean; statement: number; expands: boolean };

/** Whether `body` holds an expansion: `$` before a character that is no space, or a backtick. */
function bodyExpands(body: string): boolean {
  for (let at = 0; at < body.length; at += 1) {
    const char = body[at];
    if (char === "\\") at += 1;
    else if (char === "`" || (char === "$" && /\S/u.test(body[at + 1] ?? ""))) return true;
  }
  return false;
}

/**
 * The bodies of `opened`, in order, and where the line after `newline` starts once they are
 * skipped: each body runs to the line that is exactly its delimiter. A body is text the command
 * writes or reads, never a statement, so a conflict marker such as `>>>>>>> main` in it is not a
 * redirection.
 */
function hereDocumentBodies(
  command: string,
  newline: number,
  opened: readonly HereDocument[],
): { bodies: string[]; next: number } {
  let at = newline + 1;
  const bodies: string[] = [];
  for (const { delimiter, tabs } of opened) {
    const lines: string[] = [];
    while (at < command.length) {
      const end = command.indexOf("\n", at);
      const line = command.slice(at, end === -1 ? command.length : end);
      at = end === -1 ? command.length : end + 1;
      if ((tabs ? line.replace(/^\t+/u, "") : line) === delimiter) break;
      lines.push(line);
    }
    bodies.push(lines.join("\n"));
  }
  return { bodies, next: at };
}

/**
 * Where an expansion that starts at `start` ends: the backtick that closes one, or the `)` or `}`
 * that closes `$(`, `<(`, `>(`, or `${`, past nested pairs and quoted text. One left open runs to
 * the end of the command.
 */
function expansionEnd(command: string, start: number): number {
  if (command[start] === "`") {
    for (let at = start + 1; at < command.length; at += 1)
      if (command[at] === "\\") at += 1;
      else if (command[at] === "`") return at;
    return command.length - 1;
  }
  return pairEnd(command, start + 1);
}

/**
 * Where the `)` or `}` that closes the `(` or `{` at `start` is, past nested pairs and quoted text;
 * one left open runs to the end of the command.
 */
function pairEnd(command: string, start: number): number {
  const [open, close] = command[start] === "{" ? ["{", "}"] : ["(", ")"];
  let depth = 0;
  for (let at = start; at < command.length; at += 1) {
    const char = command[at];
    if (char === "\\") at += 1;
    else if (char === "'" || char === '"') {
      const end = command.indexOf(char, at + 1);
      at = end === -1 ? command.length : end;
    } else if (char === open) depth += 1;
    else if (char === close && (depth -= 1) === 0) return at;
  }
  return command.length - 1;
}

/** Whether an expansion Lervo keeps in one word starts at `at`, outside quotes. */
function startsExpansion(command: string, at: number): boolean {
  const char = command[at]!;
  const next = command[at + 1];
  return (
    char === "`" ||
    (char === "$" && (next === "(" || next === "{")) ||
    ((char === "<" || char === ">") && next === "(")
  );
}

/**
 * Words that keep the next in a command's place, where `(` opens a subshell: a reserved word, with
 * any subshell's `(` before it, as in `({` and `(if`; `(` itself; and `time`'s `-p`.
 */
const LEADS_COMMAND = /^(?:\(+|\(*(?:!|time|-p|if|then|else|elif|do|while|until|\{))$/u;

/**
 * A statement's words from its command on, without the reserved words and the subshell `(`s before
 * it: `(cd`, `then cd`, and `({ cd` all start with `cd`.
 */
export function shellWordsFromCommand(words: readonly string[]): string[] {
  const first = words.findIndex((word) => !LEADS_COMMAND.test(word));
  if (first === -1) return [];
  return [words[first]!.replace(/^\(+/u, ""), ...words.slice(first + 1)];
}

/**
 * Whether a `(` after `words`, and after `word` when one has started, opens a subshell: in a
 * command's place, after nothing or only words that keep it, and with no word started but `(`s.
 * Anywhere else zsh reads it as a glob's group, whose `|` is a choice, not a pipe.
 */
function commandPosition(words: readonly string[], word: string | null): boolean {
  return (word === null || /^\(*$/u.test(word)) && words.every((each) => LEADS_COMMAND.test(each));
}

/**
 * Whether the `(` at `at` opens an arithmetic command, `((n > 1))`, whose `>` compares and writes
 * no file: a second `(` follows it, and the two close together. `((ls > a); ls)` closes them apart,
 * so the shell reads two subshells there.
 */
function opensArithmetic(command: string, at: number): boolean {
  return command[at + 1] === "(" && command[pairEnd(command, at + 1) + 1] === ")";
}

/**
 * Splits a command into statements at `;`, `&&`, `||`, `|`, `&`, and line ends, outside quotes,
 * and keeps each here-document body with the statement that opened it. The `|` of `>|`, which
 * writes over a file the shell would protect, and the `&` of `&>`, `2>&1`, and `<&0`, which
 * redirect, stay in their words. An unquoted `$(…)`, `${…}`, `<(…)`, `>(…)`, or backtick
 * substitution stays in its word whole, as the shell reads it: `cat $(true )old/x` is one word
 * after `cat`, not two (ADR-0743). So does a `(…)` group outside a command's place, which zsh
 * reads as a glob: `npm --s(c|x)r=./s.sh` is one word, not a pipe (ADR-0761), and so does an
 * arithmetic command, `((n > 1))`. The `)` that closes an open subshell ends its last word and is in
 * none: `(ls > a)` writes `a`. The statement goes on after it, as `(ls) > a` does. A `)` with no
 * subshell open stays in its word, so a `case` branch's `rm)` names no command; inside a subshell
 * the reader cannot tell a branch's `)` from the subshell's. Inside double
 * quotes, `\\` keeps `$`, a backtick, `"`, or `\\` as written, and drops a line end, as the shell
 * does. Each statement records which words and bodies the shell may make other than written, and
 * the subshells it opens and closes.
 */
export function shellStatements(command: string): Words[] {
  const all: Scanned[] = [];
  let lineStart = 0;
  let words: string[] = [];
  let expanded: boolean[] = [];
  let quoted: boolean[] = [];
  let word = "";
  // The word's text outside quotes, each quoted or escaped character as `_`: what may glob.
  let bare = "";
  let expands = false;
  let quotes = false;
  let quote: "'" | '"' | null = null;
  let started = false;
  // The subshells opened and not yet closed: only their `)` ends a word.
  let subshells = 0;
  // Those the current statement opens, and the word count at each it closes.
  let opened = 0;
  let closed: number[] = [];
  const endWord = () => {
    if (started) {
      words.push(word);
      expanded.push(expands || shellPatterned(bare));
      quoted.push(quotes);
    }
    word = "";
    bare = "";
    expands = false;
    quotes = false;
    started = false;
  };
  const endStatement = () => {
    endWord();
    const last = all.at(-1);
    if (words.length > 0)
      all.push({
        words,
        expanded,
        quoted,
        ...(opened === 0 ? {} : { opened }),
        ...(closed.length === 0 ? {} : { closed }),
      });
    else if (closed.length > 0 && last !== undefined)
      all[all.length - 1] = {
        ...last,
        closed: [...(last.closed ?? []), ...closed.map(() => last.words.length)],
      };
    opened = 0;
    closed = [];
    words = [];
    expanded = [];
    quoted = [];
  };
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at]!;
    const following = command[at + 1] ?? "";
    if (quote !== null) {
      bare += "_";
      if (char === quote) quote = null;
      else if (quote === '"' && char === "\\" && /^[$`"\\\n]$/u.test(following)) {
        if (following !== "\n") word += following;
        at += 1;
      } else {
        if (quote === '"' && (char === "`" || (char === "$" && /^[^\s"]$/u.test(following))))
          expands = true;
        word += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      quotes = true;
      started = true;
    } else if (char === "\\" && at + 1 < command.length) {
      word += command[(at += 1)]!;
      bare += "_";
      quotes = true;
      started = true;
    } else if (startsExpansion(command, at)) {
      const end = expansionEnd(command, at);
      word += command.slice(at, end + 1);
      expands = true;
      started = true;
      at = end;
    } else if (
      char === "(" &&
      (!commandPosition(words, started ? word : null) || opensArithmetic(command, at))
    ) {
      const end = pairEnd(command, at);
      word += command.slice(at, end + 1);
      bare += command.slice(at, end + 1);
      started = true;
      at = end;
    } else if (char === " " || char === "\t") endWord();
    else if (char === ")" && subshells > 0) {
      endWord();
      subshells -= 1;
      closed.push(words.length);
    } else if (char === "\n") {
      endStatement();
      const documents = hereDocuments(all.slice(lineStart));
      if (documents.length > 0) {
        const { bodies, next } = hereDocumentBodies(command, at, documents);
        documents.forEach(({ statement, expands: bodyMayExpand }, index) => {
          const opener = all[lineStart + statement]!;
          all[lineStart + statement] = {
            ...opener,
            bodies: [...(opener.bodies ?? []), bodies[index]!],
            expandedBodies: [
              ...(opener.expandedBodies ?? []),
              bodyMayExpand && bodyExpands(bodies[index]!),
            ],
          };
        });
        at = next - 1;
      }
      lineStart = all.length;
    } else if (char === ";") endStatement();
    else if (char === "&" && command[at + 1] === "&") {
      endStatement();
      at += 1;
    } else if (char === "&" && command[at + 1] !== ">" && !/[<>]$/u.test(word)) endStatement();
    else if (char === "|" && !word.endsWith(">")) {
      endStatement();
      if (command[at + 1] === "|") at += 1;
    } else {
      // `$x`, `$1`, `$'…'`; a `$` before a space, `"`, or an operator is the text `$`.
      if (char === "$" && /^[^\s";&|<>)]$/u.test(following)) expands = true;
      // zsh's `=gh` at a word's start is the path of the command `gh`, which `PATH` finds.
      if (char === "=" && !started && /^[^\s;&|<>=]$/u.test(following)) expands = true;
      word += char;
      // A `(` here is a subshell's, in a command's place, never a glob's group.
      if (char === "(") {
        subshells += 1;
        opened += 1;
      }
      bare += char === "(" ? "_" : char;
      started = true;
    }
  }
  endStatement();
  return all.map(({ quoted: _quoted, ...statement }) => statement);
}

/** A statement's words without its redirections: a redirection's file is no operand. */
function withoutRedirections(statement: readonly string[]): string[] {
  const words: string[] = [];
  for (let at = 0; at < statement.length; at += 1) {
    const redirect = /^\d*(?:&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<&|<)(.*)$/u.exec(statement[at]!);
    if (redirect === null) words.push(statement[at]!);
    else if (redirect[1] === "") at += 1;
  }
  return words;
}

/**
 * The files a statement's output redirections write, as its words name them, each with the place of
 * the word that names it. A descriptor, as in `2>&1` or `>&-`, is no file, and neither is a device
 * such as `/dev/null`.
 */
export function shellOutputFiles(statement: readonly string[]): { file: string; at: number }[] {
  const files: { file: string; at: number }[] = [];
  for (let at = 0; at < statement.length; at += 1) {
    const redirect = /^\d*(&>>|&>|>>|>\||>&|>)(.*)$/u.exec(statement[at]!);
    if (redirect === null) continue;
    const file = redirect[2] === "" ? statement[(at += 1)] : redirect[2];
    if (file === undefined || file.startsWith("/dev/")) continue;
    if (redirect[1] === ">&" && /^(?:\d+-?|-)$/u.test(file)) continue;
    files.push({ file, at });
  }
  return files;
}

/** How many of `words` are leading variable assignments. */
function assignmentsAhead(words: readonly string[]): number {
  let first = 0;
  while (first < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[first]!)) first += 1;
  return first;
}

/**
 * A statement's command and its words, without the reserved words, subshell `(`s, and variable
 * assignments before it, as in `(time X=1 git commit`, or its redirections: a redirection's file is
 * written or fed in, never an operand the command reads.
 */
export function shellCommandWords(statement: readonly string[]): string[] {
  const words = shellWordsFromCommand(withoutRedirections(statement));
  return words.slice(assignmentsAhead(words));
}

/** A statement's leading variable assignments: `GIT_EDITOR=x git commit` sets `GIT_EDITOR`. */
export function shellLeadingAssignments(statement: readonly string[]): string[] {
  const words = withoutRedirections(statement);
  return words.slice(0, assignmentsAhead(words));
}
