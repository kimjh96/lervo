// Which shell words the shell may make other than they are written: braces are each of their
// choices, and a glob may match files. Statement reading (`shell-statements.ts`) marks such words,
// and a Glob or Grep pattern's braces are read the same way.

/** The most words one brace expansion yields; past it the rest of the braces stay a wildcard. */
const MAXIMUM_BRACE_WORDS = 64;

/** `word`'s first brace group with a choice, as `[start, end, choices]`, or null. */
function braceGroup(word: string): [number, number, string[]] | null {
  for (let start = word.indexOf("{"); start !== -1; start = word.indexOf("{", start + 1)) {
    let depth = 0;
    const choices: string[] = [];
    let from = start + 1;
    for (let at = start; at < word.length; at += 1) {
      const character = word[at];
      if (character === "{") depth += 1;
      else if (character === "}" && (depth -= 1) === 0) {
        choices.push(word.slice(from, at));
        if (choices.length > 1) return [start, at, choices];
        // `{a..c}` is a sequence Lervo does not count out: any name stands for it.
        if (/^[^,{}]*\.\.[^,{}]*$/u.test(choices[0]!)) return [start, at, ["*"]];
        break;
      } else if (character === "," && depth === 1) {
        choices.push(word.slice(from, at));
        from = at + 1;
      }
    }
  }
  return null;
}

/**
 * Each word `word`'s braces expand to, at most `MAXIMUM_BRACE_WORDS`: a shell word, or a glob
 * a tool matches, since both read `{a,b}` as either choice.
 */
export function braceWords(word: string): string[] {
  const done: string[] = [];
  const pending = [word];
  while (pending.length > 0) {
    const next = pending.shift()!;
    const group = braceGroup(next);
    if (group === null) done.push(next);
    else if (done.length + pending.length + group[2].length > MAXIMUM_BRACE_WORDS)
      done.push(next.replace(/\{[^]*\}/u, "*"));
    else {
      const [start, end, choices] = group;
      for (const choice of choices)
        pending.push(`${next.slice(0, start)}${choice}${next.slice(end + 1)}`);
    }
  }
  return done;
}

/**
 * A glob's characters: `*`, `?`, a `[` that a later `]` closes, and `(`, which opens zsh's group
 * `(a|b)` and, after `*`, `?`, `+`, `@`, or `!`, bash's extended glob. A `[` with no `]` after it
 * is the text `[`, so `[ -f x ]`'s first word is the program `[`. zsh's `EXTENDED_GLOB` adds `^`,
 * `#`, and `~`, which are off by default and not read here, and its `<1-9>` makes only digits,
 * which no option name holds.
 */
const GLOB = /[*?(]|\[.*\]/u;

/** Where the shell's first pattern in `text` starts, a glob or braces with a choice, or -1. */
function patternAt(text: string): number {
  const glob = GLOB.exec(text)?.index ?? -1;
  const brace = braceGroup(text)?.[0] ?? -1;
  return glob === -1 || brace === -1 ? Math.max(glob, brace) : Math.min(glob, brace);
}

/**
 * Whether the shell may make other words of `text` than it is written as: braces always expand,
 * `{-r,./h.js}` to two words, and a glob does where a file matches it, `-[r]` to `-r` where a file
 * is so named.
 */
export function shellPatterned(text: string): boolean {
  return patternAt(text) !== -1;
}
