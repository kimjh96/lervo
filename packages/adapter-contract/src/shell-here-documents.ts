// The here-documents a line of a shell command opens and their bodies: text the command feeds in,
// never statements of its own (ADR-0761).

/**
 * A here-document a line opens, which of the line's statements opened it, and whether its body is
 * expanded, as it is when its delimiter has no quote.
 */
type HereDocument = {
  delimiter: string;
  tabs: boolean;
  statement: number;
  expands: boolean;
};

/**
 * The here-document delimiters a line's statements open, in order: `<<EOF`, `<< 'EOF'`, and
 * `<<-EOF`, whose body may indent its lines with tabs. `<<<` is a here-string and opens none.
 */
function hereDocuments(line: readonly Opener[]): HereDocument[] {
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

/** A statement as it is read: its words, whether each holds a quote, and the bodies it keeps. */
type Opener = {
  readonly words: readonly string[];
  readonly quoted: readonly boolean[];
  readonly bodies?: readonly string[];
  readonly expandedBodies?: readonly boolean[];
};

/**
 * Keeps the bodies of the here-documents the statements of `all` from `lineStart` open with the
 * statement that opened each, and returns where reading goes on: the last character of the last
 * body, or the line end at `newline` when the line opens none.
 */
export function keepHereDocumentBodies<Statement extends Opener>(
  command: string,
  newline: number,
  all: Statement[],
  lineStart: number,
): number {
  const opened = hereDocuments(all.slice(lineStart));
  if (opened.length === 0) return newline;
  const { bodies, next } = hereDocumentBodies(command, newline, opened);
  opened.forEach(({ statement, expands }, index) => {
    const opener = all[lineStart + statement]!;
    all[lineStart + statement] = {
      ...opener,
      bodies: [...(opener.bodies ?? []), bodies[index]!],
      expandedBodies: [...(opener.expandedBodies ?? []), expands && bodyExpands(bodies[index]!)],
    };
  });
  return next - 1;
}
