// Which statements of a text a loop may run more than once (ADR-0743): a loop's body, from its
// `do` to its `done` or inside the `{ }` zsh takes for one, and the condition of a `while` or an
// `until`, which runs before each pass. A statement before or after a loop runs once.

/** Words that may stand before the command a statement runs, past which its loop words are. */
const PRECEDING = new Set(["if", "then", "else", "elif", "!", "time"]);
/** Loops whose condition, a list of statements up to `do`, runs again before each pass. */
const CONDITIONS = new Set(["while", "until"]);
/** Loops whose header is read once; zsh's short forms run their body in the header's statement. */
const HEADERS = new Set(["for", "select", "foreach", "repeat"]);

/** Words that open a body: `do`, or the `{` zsh also takes for one. */
const BODIES = new Set(["do", "{"]);

/** What a statement is in: a loop's body, which runs again, or a group, which does not. */
type Block = "loop" | "group";

/** A word as a loop word would be, past the parentheses of a subshell it opens or closes. */
function loopWord(word: string): string {
  return word.replace(/^\(+/u, "").replace(/\)+$/u, "");
}

/**
 * By statement, whether a loop may run it more than once. A header's statement counts, since zsh's
 * `repeat 2 cmd` and `for f (a b) cmd` run their body there; a `for` loop's list of words, read once,
 * is a word of that statement too.
 */
export function shellLoopRepeats(statements: readonly (readonly string[])[]): boolean[] {
  const blocks: Block[] = [];
  // A loop whose body has not opened: a condition runs again until it does, a header does not.
  let opening: "condition" | "header" | null = null;
  return statements.map((statement) => {
    let repeats = blocks.includes("loop") || opening === "condition";
    // A header's body opens in the next statement or not at all.
    if (opening === "header" && !BODIES.has(loopWord(statement[0] ?? ""))) opening = null;
    // Past a loop word, only the word that opens its body counts: zsh's `for f (a b) {`,
    // `repeat 2 {`, and `while false {` open it in the same statement.
    let seeking = false;
    for (const word of statement) {
      const bare = loopWord(word);
      // A subshell's `(` or `)` written apart is a word of its own, with no loop word in it.
      if (bare === "") continue;
      if (seeking && !BODIES.has(bare)) continue;
      seeking = false;
      if (BODIES.has(bare)) {
        // A body a loop opens runs again; a `{` group that opens no loop runs as often as it is in.
        const block: Block = bare === "do" || opening !== null ? "loop" : "group";
        blocks.push(block);
        repeats ||= block === "loop";
        opening = null;
        continue;
      }
      if (bare === "done" || bare === "}") {
        blocks.pop();
        break;
      }
      if (CONDITIONS.has(bare) || HEADERS.has(bare)) {
        opening = CONDITIONS.has(bare) ? "condition" : "header";
        repeats = true;
        seeking = true;
        continue;
      }
      if (!PRECEDING.has(bare)) break;
    }
    return repeats;
  });
}
