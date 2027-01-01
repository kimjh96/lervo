// The lines a line of a source stands below: a value often changes on a line that does not write the
// name it belongs to, and the name stands on a line above it that is indented less.

/** Deeper than every heading of a Markdown document. */
const BELOW_HEADINGS = 7;
/** A blank line stands below whatever line comes before it. */
const BLANK = Number.POSITIVE_INFINITY;

function depthIn(path: string): (line: string) => number {
  const indent = (line: string) => {
    const at = line.search(/\S/u);
    return at === -1 ? BLANK : at;
  };
  if (!/\.mdx?$/iu.test(path)) return indent;
  return (line) => /^#{1,6}(?= )/u.exec(line)?.[0].length ?? BELOW_HEADINGS + indent(line);
}

/**
 * For `text`, the lines that a line written as `line` at the one-based `at` stands below, the
 * outermost first. In Markdown these are its headings too.
 */
export function enclosingLines(
  path: string,
  text: string,
): (line: string, at: number) => readonly string[] {
  const depthOf = depthIn(path);
  const lines = text.split("\n");
  const depths = lines.map(depthOf);
  const above: number[] = [];
  /** The nearest line above `index` that is less deep than `depth`, or -1. */
  const nearest = (index: number, depth: number) => {
    let found = index - 1;
    while (found >= 0 && depths[found]! >= depth) found = above[found]!;
    return found;
  };
  for (const [index, depth] of depths.entries()) above.push(nearest(index, depth));
  return (line, at) => {
    const chain: string[] = [];
    let index = nearest(Math.min(at - 1, lines.length), depthOf(line));
    for (; index >= 0; index = above[index]!) chain.unshift(lines[index]!);
    return chain;
  };
}
