import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { evidencePassages } from "../src/evidence-passages.js";
import { MAX_CONTEXT_SOURCE_BYTES } from "../src/index.js";

const hash = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const split = (text: string) => {
  const bytes = Buffer.from(text);
  const { passages } = evidencePassages({ bytes, expectedHash: hash(bytes) });
  for (const passage of passages) {
    const range = bytes.subarray(passage.byteStart, passage.byteEnd);
    expect(range.toString("utf8")).toBe(passage.text);
    expect(hash(range)).toBe(passage.sectionHash);
  }
  return passages.map(({ headings, text: passage }) => [headings.join(" › "), passage]);
};

describe("exact evidence passages", () => {
  it("gives each paragraph, list item, table, and code block whole, under its headings", () => {
    expect(
      split(
        [
          "Before any heading.",
          "# Runtime",
          "One paragraph\nover two lines.",
          "## Cancellation",
          "- Stop detached consumers.\n  - Keep shared work.\n- Preserve another waiter.",
          "| a | b |\n| - | - |\n| 1 | 2 |",
          "## Exceptions",
          "```md\n# not a heading\n```",
        ].join("\n\n"),
      ),
    ).toEqual([
      ["", "Before any heading."],
      ["Runtime", "One paragraph\nover two lines."],
      ["Runtime › Cancellation", "- Stop detached consumers.\n  - Keep shared work."],
      ["Runtime › Cancellation", "- Preserve another waiter."],
      ["Runtime › Cancellation", "| a | b |\n| - | - |\n| 1 | 2 |"],
      ["Runtime › Exceptions", "```md\n# not a heading\n```"],
    ]);
  });

  it("keeps exact byte ranges after a byte order mark and multi-byte text", () => {
    expect(split("\uFEFF# 실행\n\n도입.\n\n취소 조건.\n")).toEqual([
      ["실행", "도입."],
      ["실행", "취소 조건."],
    ]);
  });

  it("leaves out what states nothing: frontmatter, breaks, comments, and link definitions", () => {
    expect(
      split("---\ntitle: x\n---\n# A\n\n<!-- note -->\n\n---\n\n[ref]: https://x.test\n\nText.\n"),
    ).toEqual([["A", "Text."]]);
  });

  it("refuses changed, invalid, and oversized source bytes", () => {
    const refused = (bytes: Uint8Array, expectedHash = hash(bytes)) =>
      expect(() => evidencePassages({ bytes, expectedHash }));
    refused(Buffer.from("changed"), hash(Buffer.from("original"))).toThrow();
    refused(new Uint8Array([0xff])).toThrow();
    refused(Buffer.alloc(MAX_CONTEXT_SOURCE_BYTES + 1, 97)).toThrow();
  });
});
