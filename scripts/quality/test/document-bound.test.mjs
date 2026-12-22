import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { boundedDocumentSize } from "../lib/document-bound.mjs";

const size = (content) => ({
  bytes: Buffer.byteLength(content, "utf8"),
  lines: content.split(/\r?\n/u).length,
});

describe("documentation bound size (ADR-0876)", () => {
  const body = "## Context\n\nA reason the authors wrote.\n";

  it("counts every byte and line an author wrote", () => {
    const record = `# ADR-0009\n\nStatus: \`accepted\`\nDecision date: 2026-12-22\n${body}`;
    const authored = `# ADR-0009\nStatus: \`accepted\`\nDecision date: 2026-12-22\n${body}`;
    assert.deepEqual(boundedDocumentSize(record), size(authored));
    assert.deepEqual(boundedDocumentSize(""), { bytes: 0, lines: 0 });
  });

  it("does not count the reverse header lines or the blank lines between header lines", () => {
    const plain = `# ADR-0009\n\nStatus: \`accepted\`\n${body}`;
    const reversed = `# ADR-0009\n\nStatus: \`accepted\`\nAmended by: [ADR-0010](0010-a.md), [ADR-0011](0011-b.md)\nSuperseded in part by: [ADR-0012](0012-c.md) (the cache)\n${body}`;
    assert.deepEqual(boundedDocumentSize(reversed), boundedDocumentSize(plain));
    const listed = `# ADR-0009\n\n- Status: \`accepted\`\n- Decision date: 2026-12-22\n${body}`;
    const listedReversed = `# ADR-0009\n\n- Status: \`accepted\`\n- Decision date: 2026-12-22\n\n- Amended by: [ADR-0010](0010-a.md)\n${body}`;
    assert.deepEqual(boundedDocumentSize(listedReversed), boundedDocumentSize(listed));
  });

  it("counts a reverse-looking line in the body", () => {
    const quoted = `# ADR-0009\nStatus: \`accepted\`\n${body}Amended by: an example line in prose.\n`;
    assert.deepEqual(boundedDocumentSize(quoted), size(quoted));
  });

  it("counts CRLF line ends as written", () => {
    const plain = "# ADR-0009\r\nStatus: `accepted`\r\n## Context\r\nText.\r\n";
    const reversed =
      "# ADR-0009\r\n\r\nStatus: `accepted`\r\nAmended by: [ADR-0010](0010-a.md)\r\n## Context\r\nText.\r\n";
    assert.deepEqual(boundedDocumentSize(reversed), size(plain));
  });
});
