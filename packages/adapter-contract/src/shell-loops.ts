// Which statements of a text a loop may run more than once (ADR-0743): a loop's body, from its
// `do` to its `done`, inside the `{ }` zsh takes for one, or from `foreach` to its `end`; the
// condition of a `while` or an `until`, which runs before each pass; and zsh's short form, a
// header that opens no body, whose body is its own statement's rest or the next statement's
// sublist, up to where a compound command that body opens closes. A statement before or after a
// loop runs once.

import type { Words } from "./shell-statements.js";

/** Words that may stand before the command a statement runs, past which its loop words are. */
const PRECEDING = new Set(["then", "else", "elif", "!", "time"]);
/** Loops whose condition, a list of statements up to `do`, runs again before each pass. */
const CONDITIONS = new Set(["while", "until"]);
/** Loops whose header is read once; zsh's short forms run their body in the header's statement. */
const HEADERS = new Set(["for", "select", "repeat"]);

/** Words that open a body: `do`, or the `{` zsh also takes for one. */
const BODIES = new Set(["do", "{"]);

/** The words that close what a statement is in, and the `)` that closes a subshell. */
type Closer = "done" | "}" | "end" | "fi" | "esac" | ")";
const CLOSERS: ReadonlySet<string> = new Set<Closer>(["done", "}", "end", "fi", "esac"]);

/**
 * What a statement is in: a loop's body or a `foreach` list, which runs again; or a group, an
 * `if`, a `case`, or a subshell, which runs again only as a short form's body.
 */
type Block = { readonly closer: Closer; readonly loop: boolean; readonly short: boolean };

/** What the statements read so far leave open. */
type Open = {
  readonly blocks: Block[];
  // A loop whose body has not opened: a condition runs again until it does, a header does not.
  opening: "condition" | "header" | null;
  // Whether that loop is itself a short form's body, as its body then is.
  openingShort: boolean;
};

/**
 * Where a header's words are: its names, up to `in` or a `(…)` list; the rest of its statement, a
 * list read once or a condition; or `repeat`'s count. Past a `(…)` list or a count, a word that
 * opens no body starts the body itself.
 */
type Mode = "command" | "names" | "list" | "count" | "body";

/**
 * One statement as it is read: whether it is a short form's body, or part of one; whether it may
 * run again; and whether it closes a compound command that was one.
 */
type Reading = { short: boolean; repeats: boolean; closedShort: boolean; mode: Mode };

/** A word as a loop word would be, past the parentheses of a subshell it opens or closes. */
function loopWord(word: string): string {
  return word.replace(/^\(+/u, "").replace(/\)+$/u, "");
}

/**
 * Takes out the innermost block `closer` closes, if one is open. zsh closes a `case` with `}` as
 * well as `esac`, whether `in` or `{` opened it, and finds a `}` anywhere else in one an error.
 */
function close(blocks: Block[], closer: Closer): Block | undefined {
  const at = blocks.findLastIndex(
    (block) => block.closer === closer || (closer === "}" && block.closer === "esac"),
  );
  return at < 0 ? undefined : blocks.splice(at, 1)[0];
}

function isCloser(word: string): word is Closer {
  return CLOSERS.has(word);
}

/**
 * Reads a word in a command's place or a header's, and returns whether the next word is one: past
 * the command a statement runs, its words are operands.
 */
function readWord(open: Open, reading: Reading, word: string, bare: string): boolean {
  const { blocks } = open;
  const short = reading.short;
  if (BODIES.has(bare)) {
    // A body a loop opens runs again; a `{` group that opens no loop runs as often as it is in.
    const loop = bare === "do" || open.opening !== null;
    const closer = bare === "do" ? "done" : "}";
    blocks.push({ closer, loop, short: short || (loop && open.openingShort) });
    reading.repeats ||= loop;
    open.opening = null;
    reading.mode = "command";
    return true;
  }
  if (reading.mode === "names") {
    if (bare === "in") reading.mode = "list";
    else if (word.startsWith("(")) reading.mode = "body";
    return true;
  }
  if (reading.mode === "count") reading.mode = "body";
  if (reading.mode !== "command") return true;
  // `end` closes a `foreach` list, and is a command anywhere else.
  if (isCloser(bare)) {
    closeBlock(blocks, reading, bare);
    return false;
  }
  // zsh's `foreach f (a b)` runs the list after it, on its line or the next, up to `end`.
  if (bare === "foreach") {
    blocks.push({ closer: "end", loop: true, short });
    reading.repeats = true;
    return false;
  }
  if (CONDITIONS.has(bare) || HEADERS.has(bare)) {
    open.opening = CONDITIONS.has(bare) ? "condition" : "header";
    open.openingShort = short;
    reading.repeats = true;
    reading.mode = CONDITIONS.has(bare) ? "list" : bare === "repeat" ? "count" : "names";
    return true;
  }
  // An `if` runs its condition after it, in the same statement; a `case` reads its word.
  if (bare === "if" || bare === "case") {
    blocks.push({ closer: bare === "if" ? "fi" : "esac", loop: false, short });
    return bare === "if";
  }
  return PRECEDING.has(bare);
}

/** Closes the innermost block `closer` closes, and records whether it was a short form's body. */
function closeBlock(blocks: Block[], reading: Reading, closer: Closer): void {
  // Close first: `||=` would skip it once an earlier word of the statement closed a short body.
  const closed = close(blocks, closer);
  reading.closedShort ||= closed?.short === true;
}

/**
 * By statement, whether a loop may run it more than once. A header's statement counts, since zsh's
 * `repeat 2 cmd` and `for f (a b) cmd` run their body there; a `for` loop's list of words, read once,
 * is a word of that statement too.
 */
export function shellLoopRepeats(
  statements: readonly Pick<
    Words,
    "words" | "chained" | "opens" | "closes" | "patterns" | "quotes"
  >[],
): boolean[] {
  const open: Open = { blocks: [], opening: null, openingShort: false };
  // The statement continues a short form's body: `&&`, `||`, or `|` joins it to the one before.
  let sublist = false;
  return statements.map(
    ({ words, chained, opens = [], closes = [], patterns = [], quotes = [] }) => {
      // A header whose next statement opens no body runs that statement's sublist as its body, as
      // zsh's `for f in a b; cmd` does.
      const bodyless =
        open.opening === "header" && (quotes.includes(0) || !BODIES.has(loopWord(words[0] ?? "")));
      if (bodyless) open.opening = null;
      const short = sublist || bodyless;
      const reading: Reading = {
        short,
        repeats:
          short ||
          open.opening === "condition" ||
          open.blocks.some((block) => block.loop || block.short),
        closedShort: false,
        mode: "command",
      };
      let command = true;
      words.forEach((word, at) => {
        // A `case` pattern's words are matched, never run; past them is a command's place.
        if (patterns.includes(at)) {
          command = true;
          return;
        }
        // A word with a quote is never a reserved word: `"done"` runs a command named `done`.
        const bare = quotes.includes(at) ? `"${word}"` : loopWord(word);
        // zsh's `repeat 2 cmd` and `for f (a b) cmd`: past a count or a `(…)` list, a word that opens
        // no body is the body, in the header's own statement.
        if (reading.mode === "body" && !BODIES.has(bare)) {
          open.opening = null;
          reading.short = true;
          reading.mode = "command";
        }
        for (const _ of opens.filter((each) => each === at))
          open.blocks.push({ closer: ")", loop: false, short: reading.short });
        // A subshell's `(` or `)` written apart is a word of its own, with no loop word in it.
        if (command && bare !== "") command = readWord(open, reading, word, bare);
        // zsh reads a `}` standing alone as closing a group wherever it is, as in `{ true }`.
        else if (bare === "}") closeBlock(open.blocks, reading, "}");
        for (const _ of closes.filter((each) => each === at)) closeBlock(open.blocks, reading, ")");
      });
      // A body that is a compound command runs on past its closing word only by a joined pipeline.
      sublist = chained === true && (reading.short || reading.closedShort);
      return reading.repeats;
    },
  );
}
