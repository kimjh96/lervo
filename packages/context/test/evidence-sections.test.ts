import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { selectEvidenceSections } from "../src/evidence-sections.js";
const hash = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const pick = (text: string, maximumBytes = 700) => {
  const bytes = Buffer.from(text);
  return selectEvidenceSections({
    bytes,
    expectedHash: hash(bytes),
    query: "cancellation",
    maximumBytes,
  });
};
const picked = (text: string) => {
  const selection = pick(text);
  if (selection.status === "omitted") throw new Error(selection.omission.reason);
  return selection;
};
describe("exact evidence sections", () => {
  it("finds the operative tail clause and retains definitions, nested exceptions and ancestors", () => {
    const text =
      "# Runtime\nOverview.\n## Definitions\nWaiter means consumer.\n## Background\n" +
      "irrelevant ".repeat(300) +
      "\n## Cancellation\nStop only detached consumers.\n## Exceptions\n### Shared tasks\nPreserve another waiter.\n";
    const result = picked(text);
    expect(result.content).toContain("Stop only detached consumers.");
    expect(result.content).toContain("Waiter means consumer.");
    expect(result.content).toContain("Preserve another waiter.");
    expect(result.content).not.toContain("irrelevant");
    for (const section of result.sections)
      expect(hash(Buffer.from(text).subarray(section.byteStart, section.byteEnd))).toBe(
        section.sectionHash,
      );
  });
  it("ignores headings in fenced code and preserves UTF-8 BOM/ranges", () => {
    const text =
      "\uFEFF# Runtime\n도입.\n## Noise\n" +
      "filler ".repeat(300) +
      "\n## Cancellation\n```md\n# not a heading\n```\n취소 조건.\n";
    const result = picked(text);
    expect(result.content).toContain("```md\n# not a heading\n```");
    expect(result.content).toContain("취소 조건.");
    expect(result.content.startsWith("\uFEFF")).toBe(true);
    for (const section of result.sections)
      expect(hash(Buffer.from(text).subarray(section.byteStart, section.byteEnd))).toBe(
        section.sectionHash,
      );
  });
  it("refuses partial clauses and changed or invalid source bytes", () => {
    const text = "# Runtime\n## Cancellation\n" + "mandatory ".repeat(500);
    expect(pick(text, 200)).toEqual({
      status: "omitted",
      omission: {
        reason: "evidence_over_budget",
        bytes: Buffer.byteLength(text),
        maximumBytes: 200,
      },
    });
    expect(() =>
      selectEvidenceSections({
        bytes: Buffer.from("changed"),
        expectedHash: hash(Buffer.from("original")),
        query: "changed",
        maximumBytes: 100,
      }),
    ).toThrow();
    const invalid = new Uint8Array([0xff]);
    expect(() =>
      selectEvidenceSections({
        bytes: invalid,
        expectedHash: hash(invalid),
        query: "x",
        maximumBytes: 100,
      }),
    ).toThrow();
  });
  it("does not label a relevance miss as an empty corpus", () => {
    expect(pick("# Other\n" + "other ".repeat(1000))).toEqual({
      status: "omitted",
      omission: { reason: "evidence_no_matching_section" },
    });
  });
  it("names the section bound when the required sections fit in bytes but are too many", () => {
    // Each exception is required and each gap between them is not, so no two ranges join.
    const text = "## Exception\nx\n## Other\ny\n".repeat(65) + "## Cancellation\nStop.\n";
    expect(pick(text, Buffer.byteLength(text) - 1)).toEqual({
      status: "omitted",
      omission: { reason: "evidence_section_bound" },
    });
  });
});
