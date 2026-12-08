// Whether the shell may make a text a statement runs other than it is written (ADR-0761), as a
// denied call's reading asks of another language's code: `python3 -c "$CODE"` runs what `CODE`
// holds, and `perl -e '$x'` runs `$x`. Read from the record `shellStatements` keeps where the
// statement writes the text, and from the text itself where a program derives it.

import { shellPatterned } from "./shell-path-words.js";
import { shellStatements, type Words } from "./shell-statements.js";

/** Whether text no statement writes as such may be made: by `$`, a backtick, or a pattern. */
function mayBeMade(text: string): boolean {
  return /[$`]/u.test(text) || shellPatterned(text);
}

/** Records `expanded` for `text` in `made`: text recorded twice is made where either is. */
function note(made: Map<string, boolean>, text: string, expanded: boolean): void {
  made.set(text, made.get(text) === true || expanded);
}

/**
 * Whether the shell may make each text `statement` runs other than it is written. A word has its
 * record, and so does the value after its first `=` or its `<<<`, which the word holds: `--x="$C"`
 * and `<<<"$C"` make `$C`'s value. A here-document body has its own. A word holding a space may be
 * split again, as `env -S` splits its string: each word of that split is made where the word was
 * or where the split makes it, `${X}` in `env -S 'python3 -c ${X}'`, unless the statement writes
 * the same text itself, as `node -e 'f(x)'` does. Text Lervo joins at line ends from texts the
 * statement writes, as `git-filter-repo`'s callbacks, is made where one of them is. Any other
 * text, as what `xargs` fills, may be made where it holds `$`, a backtick, or a pattern.
 */
export function shellExpansions(statement: Words): (text: string) => boolean {
  const written = new Map<string, boolean>();
  const split = new Map<string, boolean>();
  statement.words.forEach((word, at) => {
    const expanded = statement.expanded[at]!;
    note(written, word, expanded);
    for (const value of [/^[^=]*=(.*)$/su.exec(word)?.[1], /^\d*<<<(.*)$/su.exec(word)?.[1]])
      if (value !== undefined) note(written, value, expanded);
    if (/\s/u.test(word))
      for (const again of shellStatements(word))
        again.words.forEach((part, index) => note(split, part, expanded || again.expanded[index]!));
  });
  statement.bodies?.forEach((body, at) => note(written, body, statement.expandedBodies![at]!));
  const known = (text: string) => written.get(text) ?? split.get(text);
  return (text) => {
    const lines = text.split("\n").map(known);
    return known(text) ?? (lines.includes(undefined) ? mayBeMade(text) : lines.includes(true));
  };
}
