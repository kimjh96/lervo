// The statements of a shell command a provider session runs, as claims and knowledge delivery
// read them: split at shell operators outside quotes, with here-document bodies skipped.

/** The words of one shell statement, with quotes removed. */
export type Words = { readonly words: readonly string[] };

/**
 * The here-document delimiters a line's statements open, in order: `<<EOF`, `<< 'EOF'`, and
 * `<<-EOF`, whose body may indent its lines with tabs. `<<<` is a here-string and opens none.
 */
function hereDocuments(line: readonly Words[]): { delimiter: string; tabs: boolean }[] {
  const opened: { delimiter: string; tabs: boolean }[] = [];
  for (const { words } of line)
    words.forEach((word, at) => {
      const operator = /^<<(?!<)(-?)(.*)$/u.exec(word);
      if (operator === null) return;
      const delimiter = operator[2] !== "" ? operator[2]! : words[at + 1];
      if (delimiter !== undefined && delimiter !== "")
        opened.push({ delimiter, tabs: operator[1] === "-" });
    });
  return opened;
}

/**
 * Where the line after `newline` starts once the bodies of `opened` are skipped: each body runs
 * to the line that is exactly its delimiter. A body is text the command writes or reads, never
 * a statement, so a conflict marker such as `>>>>>>> main` in it is not a redirection.
 */
function afterHereDocuments(
  command: string,
  newline: number,
  opened: readonly { delimiter: string; tabs: boolean }[],
): number {
  let at = newline + 1;
  for (const { delimiter, tabs } of opened) {
    while (at < command.length) {
      const end = command.indexOf("\n", at);
      const line = command.slice(at, end === -1 ? command.length : end);
      at = end === -1 ? command.length : end + 1;
      if ((tabs ? line.replace(/^\t+/u, "") : line) === delimiter) break;
    }
  }
  return at;
}

/**
 * Splits a command into statements at `;`, `&&`, `||`, `|`, and line ends, outside quotes, and
 * skips here-document bodies. The `|` of `>|`, which writes over a file the shell would protect,
 * stays in its word.
 */
export function shellStatements(command: string): Words[] {
  const all: Words[] = [];
  let lineStart = 0;
  let words: string[] = [];
  let word = "";
  let quote: "'" | '"' | null = null;
  let started = false;
  const endWord = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  const endStatement = () => {
    endWord();
    if (words.length > 0) all.push({ words });
    words = [];
  };
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === "\\" && at + 1 < command.length) {
      word += command[(at += 1)]!;
      started = true;
    } else if (char === " " || char === "\t") endWord();
    else if (char === "\n") {
      endStatement();
      const opened = hereDocuments(all.slice(lineStart));
      lineStart = all.length;
      if (opened.length > 0) at = afterHereDocuments(command, at, opened) - 1;
    } else if (char === ";") endStatement();
    else if (char === "&" && command[at + 1] === "&") {
      endStatement();
      at += 1;
    } else if (char === "|" && !word.endsWith(">")) {
      endStatement();
      if (command[at + 1] === "|") at += 1;
    } else {
      word += char;
      started = true;
    }
  }
  endStatement();
  return all;
}
