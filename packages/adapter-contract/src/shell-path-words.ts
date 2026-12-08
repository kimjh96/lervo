// How a shell word that names a path expands, as far as a `path` denial needs (ADR-0743): `$PWD`,
// `~+`, and `$(pwd)` are the statement's directory, a variable the command assigned earlier is its
// value, braces are each of their choices, and an expansion Lervo cannot resolve is one path
// segment of any name (`*`). What remains is a pattern that a denial matches as a glob, so
// `cat o*/x` and `cat {o,}ld/x` reach `old`. The same patterns may make an option of a word where a
// program reads options (ADR-0761): `node {-r,./h.js} a.js`.

/** The most words one brace expansion yields; past it the rest of the braces stay a wildcard. */
const MAXIMUM_BRACE_WORDS = 64;
const PWD =
  /\$\{PWD\}|\$PWD\b|^~\+(?=\/|$)|\$\(\s*pwd(?:\s+-[LP])?\s*\)|`\s*pwd(?:\s+-[LP])?\s*`/gu;
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu;
/** A substitution with none inside it, which reads first so that nested ones resolve inward out. */
const INNERMOST = /\$\([^()`]*\)|`[^`]*`/u;
/** An expansion left after the known ones: a variable, a parameter form, or a substitution. */
const UNRESOLVED = /\$\{[^}]*\}|\$\([^)]*\)|`[^`]*`|\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@*#?$!-]/gu;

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
/**
 * A word that may begin with `-`: so written, by a glob whose first part may match it (`*`, `?`, a
 * group, an extended glob, or a bracket that is negated, names `-`, or holds a range or a class).
 */
const MAY_BEGIN_WITH_DASH = /^(?:-|[*?(]|[+@!]\(|\[(?:[!^]|\]?[^\]]*(?:-|\[:)))/u;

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

/**
 * Whether the shell may make of `word` an option other than any it is written as: in an option, by
 * a pattern in its name, before `=`, as `--s*=./s.sh`; in another word, by a pattern that may begin
 * a word it makes with `-`, as `{--scr=./s.sh,}`. Any other word it makes begins as `word` does, so
 * `--filter=./packages/*` stays a filter and `./packages/*` an operand.
 */
export function patternMakesOption(word: string): boolean {
  if (word.startsWith("-")) {
    const at = patternAt(word);
    const equals = word.indexOf("=");
    return at !== -1 && (equals === -1 || at < equals);
  }
  return braceWords(word).some((made) => MAY_BEGIN_WITH_DASH.test(made));
}

/**
 * `value` with the working directory and the variables the command assigned before it put in:
 * `directory` for `$PWD`, `~+`, and `$(pwd)`, `variables` for what was assigned. Another
 * expansion, `$HOME` among them, stays as written.
 */
export function shellPathValue(
  value: string,
  directory: string,
  variables: ReadonlyMap<string, string>,
): string {
  return value
    .replace(PWD, directory)
    .replace(VARIABLE, (whole, braced?: string, bare?: string) => {
      const name = braced ?? bare!;
      return name === "HOME" ? whole : (variables.get(name) ?? whole);
    });
}

/**
 * The words `word` names a path as: `shellPathValue`, then each choice of its braces, with any
 * expansion left but `$HOME`, which `namedPath` expands, read as one path segment of any name.
 */
export function shellPathWords(
  word: string,
  directory: string,
  variables: ReadonlyMap<string, string>,
): string[] {
  let value = shellPathValue(word, directory, variables);
  for (let inner = INNERMOST.exec(value); inner !== null; inner = INNERMOST.exec(value))
    value = `${value.slice(0, inner.index)}*${value.slice(inner.index + inner[0].length)}`;
  const unresolved = value.replace(UNRESOLVED, (whole) =>
    /^\$(?:HOME\b|\{HOME\})/u.test(whole) ? whole : "*",
  );
  return braceWords(unresolved);
}
