import { createHash } from "node:crypto";
import { fromMarkdown } from "mdast-util-from-markdown";
import { ContextQualityError } from "./quality-request.js";
import { MAX_CONTEXT_SOURCE_BYTES } from "./source-limits.js";

/** One whole block of a Markdown document, as its exact bytes, with the headings above it. */
export interface EvidencePassage {
  /** The titles of the headings the block stands under, the outermost first. */
  headings: readonly string[];
  text: string;
  byteStart: number;
  byteEnd: number;
  sectionHash: string;
}

/** Nodes that say nothing alone. A heading is not one: its title goes with the blocks under it. */
const NOT_A_PASSAGE: ReadonlySet<string> = new Set(["thematicBreak", "definition", "html"]);
/** What stands before the body: a byte order mark, which the parser does not count, and frontmatter. */
const BEFORE_BODY = /^\uFEFF?(?:---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$))?/u;
const hash = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Counts the byte offset of each next position of a text from the one before it. */
function byteOffsets(text: string): (position: number) => number {
  let last = 0;
  let bytes = 0;
  return (position) => {
    bytes += Buffer.byteLength(text.slice(last, position));
    last = position;
    return bytes;
  };
}

/**
 * Splits a document into its passages: each paragraph, list item, table, quotation, and code
 * block, whole and in document order. A passage never ends in the middle of a block, and it never
 * says what the rest of the document adds to it.
 */
export function evidencePassages(input: { bytes: Uint8Array; expectedHash: string }): {
  sourceHash: string;
  passages: EvidencePassage[];
} {
  if (input.bytes.byteLength > MAX_CONTEXT_SOURCE_BYTES)
    throw new ContextQualityError("context_contract_invalid");
  const sourceHash = hash(input.bytes);
  if (sourceHash !== input.expectedHash) throw new ContextQualityError("context_binding_stale");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input.bytes);
  const bodyStart = BEFORE_BODY.exec(text)![0].length;
  const byteAt = byteOffsets(text);
  const passages: EvidencePassage[] = [];
  const above: { depth: number; title: string }[] = [];
  for (const node of fromMarkdown(text.slice(bodyStart)).children) {
    if (node.type === "heading") {
      while (above.length > 0 && above.at(-1)!.depth >= node.depth) above.pop();
      const first = node.children[0]?.position?.start.offset;
      const last = node.children.at(-1)?.position?.end.offset;
      if (first !== undefined && last !== undefined)
        above.push({ depth: node.depth, title: text.slice(bodyStart + first, bodyStart + last) });
      continue;
    }
    if (NOT_A_PASSAGE.has(node.type)) continue;
    for (const block of node.type === "list" ? node.children : [node]) {
      const start = bodyStart + block.position!.start.offset!;
      const end = bodyStart + block.position!.end.offset!;
      const byteStart = byteAt(start);
      const byteEnd = byteAt(end);
      passages.push({
        headings: above.map(({ title }) => title),
        text: text.slice(start, end),
        byteStart,
        byteEnd,
        sectionHash: hash(input.bytes.subarray(byteStart, byteEnd)),
      });
    }
  }
  return { sourceHash, passages };
}
