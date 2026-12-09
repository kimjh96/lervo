// The statements of a shell command a provider session runs, as claims and knowledge delivery
// read them: split at shell operators outside quotes, with here-document bodies kept apart, and
// with which words and bodies the shell may make other than they are written (ADR-0761).

import { keepHereDocumentBodies } from "./shell-here-documents.js";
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
  /**
   * Whether `&&`, `||`, or `|` joins the statement to the next, as one sublist: `;`, `&`, and a
   * line end end it.
   */
  readonly chained?: true;
  /**
   * By the place of the word each is in, the `(`s that open a subshell and the `)`s outside quotes
   * that close one: where a compound command written with parentheses opens and closes, in order
   * with the reserved words that open and close the others.
   */
  readonly opens?: readonly number[];
  readonly closes?: readonly number[];
  /**
   * The places of the words of a `case` pattern, up to the one its `)` ends: words the shell
   * matches, never runs, past which a command's place starts.
   */
  readonly patterns?: readonly number[];
  /** The places of the words that hold a quote or a `\`, which are never reserved words. */
  readonly quotes?: readonly number[];
};

/** A statement as it is read, with whether each word holds a quote or a `\`. */
type Scanned = Words & { readonly quoted: readonly boolean[] };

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
 * Words that keep the next in a command's place, where `(` opens a subshell: a reserved word, or
 * `(` itself; and `time`'s `-p`.
 */
const LEADS_COMMAND = /^(?:!|time|-p|if|then|else|elif|do|while|until|\{|\(+)$/u;

/**
 * How many words at `at` make a zsh loop header whose own statement holds its body, and so keep
 * the next word in a command's place: `repeat` and its count, `for` or `select`, a name, and a
 * `(…)` list, or `for` and an arithmetic `((…))`. Zero when no such header starts there.
 */
function shortHeader(words: readonly string[], at: number): number {
  const [head, second, third] = words.slice(at, at + 3);
  if (head === "repeat" && second !== undefined) return 2;
  if (head === "for" && second?.startsWith("((")) return 2;
  if ((head === "for" || head === "select") && third?.startsWith("(")) return 3;
  return 0;
}

/**
 * Whether a `(` after `words`, and after `word` when one has started, opens a subshell: in a
 * command's place, after nothing or only words that keep it, and with no word started but `(`s.
 * Anywhere else zsh reads it as a glob's group, whose `|` is a choice, not a pipe.
 */
function commandPosition(words: readonly string[], word: string | null): boolean {
  if (word !== null && !/^\(*$/u.test(word)) return false;
  for (let at = 0; at < words.length;) {
    const header = shortHeader(words, at);
    if (header > 0) at += header;
    else if (LEADS_COMMAND.test(words[at]!)) at += 1;
    else return false;
  }
  return true;
}

/**
 * Whether `words` end with a `case` in a command's place, its word, and `in` or the `{` zsh also
 * takes: patterns follow. A subshell's `(` may stand in the word of the `case`, as in `(case`.
 */
function opensCase(words: readonly string[], quoted: readonly boolean[], from: number): boolean {
  const last = words.length - 1;
  return (
    last - 2 >= from &&
    (words[last] === "in" || words[last] === "{") &&
    words[last - 2]!.replace(/^\(+/u, "") === "case" &&
    !quoted[last - 2] &&
    commandPosition(words.slice(from, last - 2), null)
  );
}

/**
 * Whether a word where a pattern would start closes the `case`: zsh closes either form with `esac`
 * or `}`, and a subshell's `)` may follow it in the word.
 */
function closesCase(word: string, quoted: boolean): boolean {
  return !quoted && /^(?:esac|\})\)*$/u.test(word);
}

/**
 * Where a statement is in a `case` pattern: in none; where one starts, after `case … in` or an
 * item's `;;`, `;&`, or `;|`; or in its words, up to the `)` that ends it.
 */
type Pattern = "none" | "next" | "open";

/**
 * Whether `char` is a `case` pattern's own: `|` parts its choices and `)` ends it; a `(` may open
 * it, as in `(x)`, and anywhere else is a glob's group. The `)` after a word that closes the
 * `case` closes a subshell, as in `(case … esac)`.
 */
function inPattern(char: string, pattern: Pattern, word: string, quoted: boolean): boolean {
  return (
    pattern !== "none" &&
    (char === "(" || char === ")" || char === "|") &&
    !(char === ")" && pattern === "next" && closesCase(word, quoted))
  );
}

/**
 * Splits a command into statements at `;`, `&&`, `||`, `|`, `&`, and line ends, outside quotes,
 * and keeps each here-document body with the statement that opened it. The `|` of `>|`, which
 * writes over a file the shell would protect, and the `&` of `&>`, `2>&1`, and `<&0`, which
 * redirect, stay in their words. An unquoted `$(…)`, `${…}`, `<(…)`, `>(…)`, or backtick
 * substitution stays in its word whole, as the shell reads it: `cat $(true )old/x` is one word
 * after `cat`, not two (ADR-0743). So does a `(…)` group outside a command's place, which zsh
 * reads as a glob: `npm --s(c|x)r=./s.sh` is one word, not a pipe (ADR-0761). Inside double
 * quotes, `\\` keeps `$`, a backtick, `"`, or `\\` as written, and drops a line end, as the shell
 * does. Each statement records which words and bodies the shell may make other than written.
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
  let opens: number[] = [];
  let closes: number[] = [];
  let patterns: number[] = [];
  let pattern: Pattern = "none";
  // Where a command's place starts again: past the pattern a `case` item starts with.
  let commandFrom = 0;
  const endWord = () => {
    if (started) {
      // An item may close the `case` where a pattern would start.
      if (pattern === "next" && closesCase(word, quotes)) pattern = "none";
      else if (pattern !== "none") {
        pattern = "open";
        patterns.push(words.length);
      }
      words.push(word);
      expanded.push(expands || shellPatterned(bare));
      quoted.push(quotes);
      if (pattern === "none" && opensCase(words, quoted, commandFrom)) pattern = "next";
    }
    word = "";
    bare = "";
    expands = false;
    quotes = false;
    started = false;
  };
  const endStatement = (chained = false) => {
    endWord();
    const quotes = quoted.flatMap((each, at) => (each ? [at] : []));
    if (words.length > 0)
      all.push({
        words,
        expanded,
        quoted,
        ...(chained && { chained }),
        ...(opens.length > 0 && { opens }),
        ...(closes.length > 0 && { closes }),
        ...(patterns.length > 0 && { patterns }),
        ...(quotes.length > 0 && { quotes }),
      });
    words = [];
    expanded = [];
    quoted = [];
    opens = [];
    closes = [];
    patterns = [];
    commandFrom = 0;
    // A pattern no `)` ended ends with its statement; one yet to start may follow a line end.
    if (pattern === "open") pattern = "none";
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
    } else if (inPattern(char, pattern, word, quotes)) {
      if (char === "(" && pattern === "next" && !started) continue;
      const end = char === "(" ? pairEnd(command, at) : at;
      word += command.slice(at, end + 1);
      bare += command.slice(at, end + 1);
      started = true;
      at = end;
      if (char === ")") {
        endWord();
        pattern = "none";
        commandFrom = words.length;
      }
    } else if (char === "(" && !commandPosition(words.slice(commandFrom), started ? word : null)) {
      const end = pairEnd(command, at);
      word += command.slice(at, end + 1);
      bare += command.slice(at, end + 1);
      started = true;
      at = end;
    } else if (char === " " || char === "\t") endWord();
    else if (char === "\n") {
      endStatement();
      at = keepHereDocumentBodies(command, at, all, lineStart);
      lineStart = all.length;
    } else if (char === ";") {
      endStatement();
      // `;;`, `;&`, and `;|` end a `case` item: the next statement starts with a pattern.
      if (following === ";" || following === "&" || following === "|") {
        pattern = "next";
        at += 1;
      }
    } else if (char === "&" && command[at + 1] === "&") {
      endStatement(true);
      at += 1;
    } else if (char === "&" && command[at + 1] !== ">" && !/[<>]$/u.test(word)) endStatement();
    else if (char === "|" && !word.endsWith(">")) {
      endStatement(true);
      if (command[at + 1] === "|") at += 1;
    } else {
      // `$x`, `$1`, `$'…'`; a `$` before a space, `"`, or an operator is the text `$`.
      if (char === "$" && /^[^\s";&|<>)]$/u.test(following)) expands = true;
      // zsh's `=gh` at a word's start is the path of the command `gh`, which `PATH` finds.
      if (char === "=" && !started && /^[^\s;&|<>=]$/u.test(following)) expands = true;
      word += char;
      // A `(` here is a subshell's, in a command's place, never a glob's group.
      bare += char === "(" ? "_" : char;
      // The word the parenthesis is in is the next a statement records.
      if (char === "(") opens.push(words.length);
      else if (char === ")") closes.push(words.length);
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

/** How many of `words` are leading variable assignments. */
function assignmentsAhead(words: readonly string[]): number {
  let first = 0;
  while (first < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[first]!)) first += 1;
  return first;
}

/**
 * A statement's command and its words, without leading variable assignments or redirections:
 * a redirection's file is written or fed in, never an operand the command reads.
 */
export function shellCommandWords(statement: readonly string[]): string[] {
  const words = withoutRedirections(statement);
  return words.slice(assignmentsAhead(words));
}

/** A statement's leading variable assignments: `GIT_EDITOR=x git commit` sets `GIT_EDITOR`. */
export function shellLeadingAssignments(statement: readonly string[]): string[] {
  const words = withoutRedirections(statement);
  return words.slice(0, assignmentsAhead(words));
}
