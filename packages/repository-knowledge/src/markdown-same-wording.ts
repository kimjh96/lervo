// Whether two Markdown texts say the same words: they differ only in spacing, line wrapping, table
// padding, or in how the words are split into paragraphs and bullets. A rewrite that does no more is
// not worth an agent's review and a commit (ADR-1161).
import { fromMarkdown } from "mdast-util-from-markdown";

interface MarkdownNode {
  type: string;
  value?: string;
  ordered?: boolean | null;
  start?: number | null;
  children?: MarkdownNode[];
  [field: string]: unknown;
}

/** Nodes that only group words. Their edges part two words and say nothing more. */
const GROUPING = new Set(["root", "paragraph", "listItem"]);

const TABLE_DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;

/** A table is text here, so the dashes that only pad its columns are brought to one length. */
function withoutTablePadding(value: string): string {
  return value
    .split("\n")
    .map((line) =>
      line.includes("|") && TABLE_DELIMITER_ROW.test(line) ? line.replace(/-+/gu, "---") : line,
    )
    .join("\n");
}

/** What a reader gets, in order: the words, and everything that is more than spacing or grouping. */
function read(node: MarkdownNode, said: (string | object)[]): void {
  const say = (part: string | object) => {
    if (typeof part === "string" && typeof said.at(-1) === "string")
      said[said.length - 1] = `${said.at(-1) as string}${part}`;
    else said.push(part);
  };
  const { type, value, children = [] } = node;
  if (type === "text") return say(withoutTablePadding(value!));
  if (type === "break") return say(" ");
  if (GROUPING.has(type)) {
    say(" ");
    for (const child of children) read(child, said);
    return say(" ");
  }
  if (type === "list") {
    children.forEach((item, index) => {
      // A number can be referred to; a bullet cannot.
      if (node.ordered === true) say({ number: (node.start ?? 1) + index });
      read(item, said);
    });
    return;
  }
  // Code keeps its exact bytes, because its spacing can be meaning.
  const { position: _position, children: _children, ...fields } = node;
  say(fields);
  for (const child of children) read(child, said);
  say({ end: type });
}

function wording(content: string): string {
  const said: (string | object)[] = [];
  read(fromMarkdown(content) as unknown as MarkdownNode, said);
  return JSON.stringify(
    said
      .map((part) =>
        typeof part === "string" ? part.replace(/\s+/gu, " ").replace(/ ?\| ?/gu, "|") : part,
      )
      // Spacing beside a heading, a number, or a code block parts nothing.
      .map((part, index, all) => {
        if (typeof part !== "string") return part;
        const edge = (beside: string | object | undefined) =>
          beside === undefined || (typeof beside === "object" && isBlock(beside));
        const start = edge(all[index - 1]) ? part.trimStart() : part;
        return edge(all[index + 1]) ? start.trimEnd() : start;
      })
      .filter((part) => part !== ""),
  );
}

const INLINE = new Set([
  "delete",
  "emphasis",
  "footnoteReference",
  "html",
  "image",
  "imageReference",
  "inlineCode",
  "link",
  "linkReference",
  "strong",
]);

function isBlock(part: object): boolean {
  const { type, end } = part as { type?: string; end?: string };
  return !INLINE.has(type ?? end ?? "");
}

export function markdownWordsUnchanged(left: string, right: string): boolean {
  return left === right || wording(left) === wording(right);
}
