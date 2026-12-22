import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { describe, it } from "vitest";

import { boundedDocumentSize, documentBoundFailures } from "../lib/document-bound.mjs";

const size = (content) => ({
  bytes: Buffer.byteLength(content, "utf8"),
  lines: content.split(/\r?\n/u).length,
});

describe("documentation bound size (ADR-0876)", () => {
  const body = "## Context\n\nA reason the authors wrote.\n";
  const plain = `# ADR-0009\n\nStatus: \`accepted\`\n${body}`;

  it("counts every byte and line an author wrote, header blank lines included", () => {
    assert.deepEqual(boundedDocumentSize(plain), size(plain));
    assert.deepEqual(boundedDocumentSize(""), { bytes: 0, lines: 0 });
    const noSections = "# Notes\n\nOne.\n\nTwo.\n\nThree.\n";
    assert.deepEqual(boundedDocumentSize(noSections), size(noSections));
  });

  it("does not count reverse lines that hold only links and part labels", () => {
    const reversed = `# ADR-0009\n\nStatus: \`accepted\`\nAmended by: [ADR-0010](0010-a.md), [ADR-0011](0011-b.md)\nSuperseded in part by: [ADR-0012](0012-c.md) (the cache)\n${body}`;
    assert.deepEqual(boundedDocumentSize(reversed), size(plain));
    const listed = `# ADR-0009\n\n- Status: \`accepted\`\n${body}`;
    const listedReversed = `# ADR-0009\n\n- Status: \`accepted\`\n- Amended by: [ADR-0010](0010-a.md)\n${body}`;
    assert.deepEqual(boundedDocumentSize(listedReversed), size(listed));
  });

  it("does not count the blank line the planner writes before its lines", () => {
    const separated = `# ADR-0009\n\nStatus: \`accepted\`\n\nAmended by: [ADR-0010](0010-a.md)\n${body}`;
    assert.deepEqual(boundedDocumentSize(separated), size(plain));
  });

  it("counts what an author wrote on a reverse line, without its links", () => {
    const amended = `# ADR-0009\n\nStatus: \`accepted\`\nAmended by: [ADR-0010](0010-a.md) (command behavior is retired)\n${body}`;
    const withoutLink = amended.replace("[ADR-0010](0010-a.md)", "");
    assert.deepEqual(boundedDocumentSize(amended), size(withoutLink));
    const label = "x".repeat(121);
    const part = `# ADR-0009\n\nStatus: \`accepted\`\nSuperseded in part by: [ADR-0012](0012-c.md) (${label})\n${body}`;
    assert.deepEqual(boundedDocumentSize(part), size(part.replace("[ADR-0012](0012-c.md)", "")));
    const bare = `# ADR-0009\n\nStatus: \`accepted\`\nAmended by: ADR-0010\n${body}`;
    assert.deepEqual(boundedDocumentSize(bare), size(bare));
  });

  it("counts a reverse-looking line in the body or past the 80 header lines", () => {
    const line = "Amended by: [ADR-0010](0010-a.md)\n";
    const quoted = `${plain}${line}`;
    assert.deepEqual(boundedDocumentSize(quoted), size(quoted));
    const at = (index) => `${"text\n".repeat(index)}${line}end\n`;
    assert.deepEqual(boundedDocumentSize(at(79)), size("text\n".repeat(79) + "end\n"));
    assert.deepEqual(boundedDocumentSize(at(80)), size(at(80)));
  });

  it("reads the header after front matter", () => {
    const front = `---\n${"key: value\n".repeat(40)}---\n`;
    const text = "text\n".repeat(79);
    const line = "Amended by: [ADR-0010](0010-a.md)\n";
    assert.deepEqual(
      boundedDocumentSize(`${front}${text}${line}end\n`),
      size(`${front}${text}end\n`),
    );
  });

  it("counts CRLF line ends as written", () => {
    const written = "# ADR-0009\r\nStatus: `accepted`\r\n## Context\r\nText.\r\n";
    const reversed = written.replace(
      "## Context",
      "Amended by: [ADR-0010](0010-a.md)\r\n## Context",
    );
    assert.deepEqual(boundedDocumentSize(reversed), size(written));
  });
});

describe("documentation bound failures", () => {
  it("allows 16,384 bytes and 240 lines, and names what is past them", () => {
    assert.deepEqual(documentBoundFailures("docs/a.md", "x".repeat(16_384)), []);
    assert.deepEqual(documentBoundFailures("docs/a.md", "x".repeat(16_385)), [
      "docs/a.md: 16385 bytes exceeds the 16384-byte document bound; split independent concerns.",
    ]);
    assert.deepEqual(documentBoundFailures("docs/a.md", "x\n".repeat(239)), []);
    assert.deepEqual(documentBoundFailures("docs/a.md", "x\n".repeat(240)), [
      "docs/a.md: 241 lines exceeds the 240-line document bound; split independent concerns.",
    ]);
  });

  it("holds the entrypoints to their own bounds", () => {
    for (const [path, bytes] of [
      ["README.md", 12_288],
      ["AGENTS.md", 8_192],
      ["CLAUDE.md", 2_048],
    ]) {
      assert.deepEqual(documentBoundFailures(path, "x".repeat(bytes)), []);
      assert.equal(documentBoundFailures(path, "x".repeat(bytes + 1)).length, 1);
    }
  });

  it("fails long prose on a reverse line, and passes a full record that gets links", () => {
    const record = (line) =>
      `# ADR-0009\n\nStatus: \`accepted\`\n${line}## Context\n\n${"y".repeat(16_330)}\n`;
    const links = `Amended by: ${Array.from({ length: 40 }, (_, index) => `[ADR-${1000 + index}](${1000 + index}-a.md)`).join(", ")}\n`;
    assert.deepEqual(documentBoundFailures("docs/a.md", record(links)), []);
    const prose = `Amended by: [ADR-0010](0010-a.md) ${"why ".repeat(100)}\n`;
    assert.equal(documentBoundFailures("docs/a.md", record(prose)).length, 1);
  });

  it("is the only size check the documentation check applies", async () => {
    const check = await readFile(new URL("../check-docs.mjs", import.meta.url), "utf8");
    assert.match(check, /failures\.push\(\.\.\.documentBoundFailures\(document, content\)\)/u);
    assert.doesNotMatch(check, /byteLength/u);
  });
});
