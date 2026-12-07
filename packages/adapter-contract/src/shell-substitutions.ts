// The commands a shell command runs inside its own words (ADR-0743): `$(…)`, backticks, the
// process substitutions `<(…)`, `>(…)`, and zsh's `=(…)`, and the code a zsh glob qualifier runs
// (ADR-0761), read from the raw text before quotes are removed. The shell runs substitutions inside
// double quotes and in the body of a here-document whose delimiter is not quoted, never inside
// single quotes or the body of one whose delimiter is; a qualifier only outside quotes.

/** Where the `)` that closes a substitution opened just before `from` is, or the text's end. */
function closingParenthesis(text: string, from: number): number {
  let depth = 1;
  let quote: "'" | '"' | null = null;
  for (let at = from; at < text.length; at += 1) {
    const char = text[at]!;
    if (quote === "'") {
      if (char === "'") quote = null;
    } else if (char === "\\") at += 1;
    else if (quote === '"') {
      if (char === '"') quote = null;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")" && (depth -= 1) === 0) return at;
  }
  return text.length;
}

/**
 * Whether the `=` at `at` opens zsh's `=(…)`, which runs its command into a file and is that
 * file's name: at a word's start, or a redirection's file (`<=(…)`, `2>=(…)`), where `a=(1 2)` is
 * an array instead.
 */
function zshFileAt(text: string, at: number): boolean {
  return text[at] === "=" && /^[\s;&|(<>]?$/u.test(text[at - 1] ?? "");
}

/** The character that closes an `e` qualifier's string opened by one of these, else itself. */
const CLOSES: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "<": ">" };

/** `text` with one level of shell quoting removed, as zsh removes it before it runs the code. */
function unquoted(text: string): string {
  let plain = "";
  let quote: "'" | '"' | null = null;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (quote === "'" && char !== "'") plain += char;
    else if (char === quote || (quote === null && (char === "'" || char === '"')))
      quote = quote === null ? (char as "'" | '"') : null;
    else if (char === "\\" && (quote === null || /[$`"\\]/u.test(text[at + 1] ?? "")))
      plain += text[(at += 1)] ?? "";
    else plain += char;
  }
  return plain;
}

/**
 * Whether the unquoted `(` at `at` opens zsh's glob qualifiers: a group that ends a word some text
 * of which comes before it, as `.(e:'gh pr review 1':)` or `*(+f)`. zsh runs an `e` string for each
 * file the word matches, even a fixed name (`.`), and calls a `+` command so.
 */
function qualifiersAt(text: string, at: number, end: number): boolean {
  return (
    !/^[\s;&|()<>=$]?$/u.test(text[at - 1] ?? "") && /^[\s;&|()<>]?$/u.test(text[end + 1] ?? "")
  );
}

/**
 * The code glob qualifiers run: each `e` string, up to the next of the character after `e`, or the
 * one that closes `(`, `[`, `{`, or `<`, with its quotes removed; and each `+` command's name, its
 * letters, digits, and `_`, quoted or not (`+'f'`). zsh splits the qualifiers before quotes count,
 * and the delimiter may be any character, a letter too (`eXcodeX`), so Lervo reads a string from
 * every `e` in the group rather than parse the qualifiers and their arguments: the one zsh runs is
 * among them, and the rest only add text read.
 */
function qualifierCode(group: string): string[] {
  const code: string[] = [];
  for (let at = 0; at < group.length; at += 1) {
    const name =
      group[at] === "+" ? /^[\w'"]*/u.exec(group.slice(at + 1))![0].replace(/['"]/gu, "") : "";
    if (name !== "") code.push(name);
    else if (group[at] === "e" && at + 1 < group.length) {
      const close = CLOSES[group[at + 1]!] ?? group[at + 1]!;
      const end = group.indexOf(close, at + 2);
      code.push(unquoted(group.slice(at + 2, end === -1 ? group.length : end)));
    }
  }
  return code;
}

/** Where the backtick that closes one opened just before `from` is, or the text's end. */
function closingBacktick(text: string, from: number): number {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === "`") return at;
  }
  return text.length;
}

/** A here-document's delimiter as written after `<<` or `<<-` at `from`, and whether it is quoted. */
function hereDocumentAt(
  text: string,
  from: number,
): { delimiter: string; quoted: boolean; tabs: boolean; end: number } | null {
  let at = from;
  const tabs = text[at] === "-";
  if (tabs) at += 1;
  while (text[at] === " " || text[at] === "\t") at += 1;
  const start = at;
  while (at < text.length && !/[\s;&|<>()]/u.test(text[at]!)) at += 1;
  const written = text.slice(start, at);
  const delimiter = written.replace(/['"\\]/gu, "");
  if (delimiter === "") return null;
  return { delimiter, quoted: delimiter !== written, tabs, end: at };
}

/**
 * The text of every command substitution `text` runs, outermost first and each once, and the code
 * of its glob qualifiers; a substitution inside one is found when the caller reads that one. In a
 * here-document body (`body`), quotes are text, and only an unescaped `$(` or backtick starts a
 * substitution.
 */
export function shellSubstitutions(text: string, body = false): string[] {
  const found: string[] = [];
  const pending: NonNullable<ReturnType<typeof hereDocumentAt>>[] = [];
  let quote: "'" | '"' | null = null;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (char === "\\") {
      at += 1;
      continue;
    }
    if (!body && char === '"') quote = quote === '"' ? null : '"';
    else if (!body && char === "'" && quote === null) quote = "'";
    else if (char === "`") {
      const end = closingBacktick(text, at + 1);
      found.push(text.slice(at + 1, end));
      at = end;
    } else if (
      text[at + 1] === "(" &&
      ((char === "$" && text[at + 2] !== "(") ||
        (!body && quote === null && (char === "<" || char === ">" || zshFileAt(text, at))))
    ) {
      const end = closingParenthesis(text, at + 2);
      found.push(text.slice(at + 2, end));
      at = end;
    } else if (!body && quote === null && char === "(") {
      const end = closingParenthesis(text, at + 1);
      if (qualifiersAt(text, at, end)) found.push(...qualifierCode(text.slice(at + 1, end)));
    } else if (!body && quote === null && text.startsWith("<<", at) && text[at + 2] !== "<") {
      const opened = hereDocumentAt(text, at + 2);
      if (opened !== null) {
        pending.push(opened);
        at = opened.end - 1;
      } else at += 1;
    } else if (!body && quote === null && char === "\n" && pending.length > 0) {
      at += 1;
      for (const { delimiter, quoted, tabs } of pending.splice(0)) {
        const lines: string[] = [];
        while (at < text.length) {
          const end = text.indexOf("\n", at);
          const line = text.slice(at, end === -1 ? text.length : end);
          at = end === -1 ? text.length : end + 1;
          if ((tabs ? line.replace(/^\t+/u, "") : line) === delimiter) break;
          lines.push(line);
        }
        if (!quoted) found.push(...shellSubstitutions(lines.join("\n"), true));
      }
      at -= 1;
    }
  }
  return found;
}
