// How a shell word that names a path expands, as far as a `path` denial needs (ADR-0743): `$PWD`,
// `~+`, and `$(pwd)` are the statement's directory, a variable the command assigned earlier is its
// value, braces are each of their choices, and an expansion Lervo cannot resolve is one path
// segment of any name (`*`). What remains is a pattern that a denial matches as a glob, so
// `cat o*/x` and `cat {o,}ld/x` reach `old`.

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
