// Release notes are Markdown that GitHub renders, and GitHub turns a bare `@word` into a mention:
// it links a user or team and lists them as a release contributor. Intent summaries name agents,
// people, and scoped packages as plain text, so every bare `@word` becomes code before publication.

// `@user`, `@org/team`, or `@scope/package.name` with an optional `@version`. An `@` right after a
// letter, digit, or underscore (`a@b.io`) is an address, not a mention, and stays as written.
const mention = /(?<!\w)@[A-Za-z0-9][\w-]*(?:\/[\w-]+(?:\.[\w-]+)*(?:@[\w-]+(?:\.[\w-]+)*)?)?/gu;
// Link addresses GitHub never mentions in, where code would break the address: a link
// destination, an autolink, and a bare `scheme://` or `www.` address.
const linkAddress =
  /^(?:\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)|<[A-Za-z][A-Za-z0-9.+-]{1,31}:[^\s<>]*>|(?:[A-Za-z][A-Za-z0-9.+-]*:\/\/|www\.)[^\s<>]+)/u;
const fenceOpening = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/u;

function closesFence(line, fence) {
  const closing = /^ {0,3}(`+|~+)[ \t]*$/u.exec(line)?.[1];
  return closing !== undefined && closing[0] === fence[0] && closing.length >= fence.length;
}

/** Where the backtick run of exactly `length` that closes a code span starts, or -1. */
function closingRun(line, from, length) {
  for (const run of line.slice(from).matchAll(/`+/gu))
    if (run[0].length === length) return from + run.index;
  return -1;
}

/**
 * One mention as code. Next to a backtick, a backtick span would join that run and change which
 * text is code, so it uses an HTML code element instead.
 */
function codeMention(word, before, after) {
  return before === "`" || after === "`" ? `<code>${word}</code>` : `\`${word}\``;
}

/** The link address starting at `index`, or null; a bare address starts no word. */
function addressAt(line, index) {
  const address = linkAddress.exec(line.slice(index))?.[0];
  if (address === undefined) return null;
  return address.startsWith("]") || address.startsWith("<") || !/\w/u.test(line[index - 1] ?? "")
    ? address
    : null;
}

function codeLineMentions(line) {
  let output = "";
  let text = "";
  const flush = (next) => {
    output += text.replace(mention, (word, offset) =>
      codeMention(
        word,
        offset === 0 ? output.at(-1) : text[offset - 1],
        text[offset + word.length] ?? next,
      ),
    );
    text = "";
  };
  let index = 0;
  while (index < line.length) {
    const character = line[index];
    const address = addressAt(line, index);
    if (character === "\\" && index + 1 < line.length) {
      // An escaped character is literal: `\@` is no mention, and `\\` leaves the next `@` one.
      flush(line[index + 1]);
      output += line.slice(index, index + 2);
      index += 2;
    } else if (address !== null) {
      // Kept as written, like a code span.
      flush(address[0]);
      output += address;
      index += address.length;
    } else if (character !== "`") {
      text += character;
      index += 1;
    } else {
      const run = /^`+/u.exec(line.slice(index))[0];
      const close = closingRun(line, index + run.length, run.length);
      if (close === -1) {
        // No span closes this run, so it is literal; escaped, it cannot pair with a mention's code.
        text += "\\`".repeat(run.length);
        index += run.length;
      } else {
        flush("`");
        output += line.slice(index, close + run.length);
        index = close + run.length;
      }
    }
  }
  flush(undefined);
  return output;
}

/**
 * The Markdown with every bare `@word` in code. Code spans, fenced blocks, backslash escapes, and
 * email addresses stay as written.
 */
export function codeMentions(markdown) {
  let fence = null;
  return markdown
    .split("\n")
    .map((line) => {
      if (fence !== null) {
        if (closesFence(line, fence)) fence = null;
        return line;
      }
      fence = fenceOpening.exec(line)?.[1] ?? null;
      return fence === null ? codeLineMentions(line) : line;
    })
    .join("\n");
}
