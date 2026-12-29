import { describe, expect, it } from "vitest";

import {
  documentNormalizationSplit,
  partsOfUndoneSplits,
  sha256,
  splitHeldBy,
  type DocumentNormalizationSplit,
} from "../src/index.js";

const INDEX = "# Guide\n\n- [First](guide/first.md)\n- [Second](guide/second.md)\n";
const FIRST = "docs/guide/first.md";
const SECOND = "docs/guide/second.md";
const guide: DocumentNormalizationSplit = {
  sourcePath: "docs/guide.md",
  sourceContentHash: sha256("# Guide\n"),
  sourceOutputHash: sha256(INDEX),
  partPaths: [FIRST, SECOND],
};
const undone = (
  held: readonly string[],
  splits: DocumentNormalizationSplit[] = [guide],
  parts = splits.flatMap((split) => split.partPaths),
) => [
  ...partsOfUndoneSplits({
    splits,
    parts: new Set(parts),
    held: (split) => held.includes(split.sourcePath),
  }),
];

describe("the split a normalization record describes", () => {
  const output = (path: string) => `  - contentHash: ${sha256(path)}\n    path: ${path}\n`;

  it("names the source, the hash the split gave it, and the other outputs", () => {
    expect(
      documentNormalizationSplit(
        `sourcePath: docs/guide.md\nsourceContentHash: ${sha256("old")}\noutputs:\n${output("docs/guide.md")}${output(FIRST)}`,
      ),
    ).toEqual({
      sourcePath: "docs/guide.md",
      sourceContentHash: sha256("old"),
      sourceOutputHash: sha256("docs/guide.md"),
      partPaths: [FIRST],
    });
  });

  it("keeps a split that left no file at its source", () => {
    expect(
      documentNormalizationSplit(`sourcePath: docs/guide.md\noutputs:\n${output(FIRST)}`),
    ).toMatchObject({ sourceOutputHash: null, partPaths: [FIRST] });
  });

  it.each([
    ["wrote only its source", `sourcePath: docs/guide.md\noutputs:\n${output("docs/guide.md")}`],
    ["names no outputs", "sourcePath: docs/guide.md\n"],
    ["does not parse", "outputs: [\n"],
  ])("reads no split from a record that %s", (_, text) => {
    expect(documentNormalizationSplit(text)).toBeNull();
  });
});

describe("a source that leaves its text to the parts of its split", () => {
  it.each([
    ["the text the split wrote", INDEX],
    ["a link", "[First](guide/first.md)"],
    ["a link with an anchor", "[First](guide/first.md#old)"],
    ["a link from the same folder", "[First](./guide/first.md)"],
    ["a link with a title", '[First](guide/first.md "one")'],
    ["a link in angle brackets", "[First](<guide/first.md>)"],
    ["a reference link", "[First][f]\n\n[f]: guide/first.md"],
    ["a path from the repository root", "[First](/docs/guide/first.md)"],
    ["the folder", "[Parts](guide/)"],
    ["code", "`docs/guide/first.md`"],
    ["HTML", '<a href="guide/first.md">First</a>'],
  ])("is known by %s", (_, text) => {
    expect(splitHeldBy(guide, text)).toBe(true);
  });

  it("is known by a part's percent-encoded name", () => {
    const korean = { ...guide, partPaths: ["docs/안내/첫째.md"] };
    expect(splitHeldBy(korean, `[1](${encodeURI("안내/첫째.md")})`)).toBe(true);
    expect(splitHeldBy(korean, "[1](안내/첫째.md)")).toBe(true);
  });

  it("is not one that names no part, or a folder the source is in too", () => {
    expect(splitHeldBy(guide, "# Guide\n\nThe whole text again, a guide.\n")).toBe(false);
    const beside = { ...guide, partPaths: ["docs/first.md"] };
    expect(splitHeldBy(beside, "# Guide\n\nSee docs/ for more.\n")).toBe(false);
  });

  it("is what the split wrote there, even when it names no part", () => {
    const text = "# Guide\n\nThe parts say the rest.\n";
    expect(splitHeldBy({ ...guide, sourceOutputHash: sha256(text) }, text)).toBe(true);
  });

  it("is one that is gone only when the split removed it", () => {
    expect(splitHeldBy(guide, null)).toBe(false);
    expect(splitHeldBy({ ...guide, sourceOutputHash: null }, null)).toBe(true);
  });
});

describe("the parts of undone splits", () => {
  it("are every part of a split that no longer holds them", () => {
    expect(undone([])).toEqual([FIRST, SECOND]);
    expect(undone(["docs/guide.md"])).toEqual([]);
  });

  it("are only among the asked paths", () => {
    expect(undone([], [guide], [SECOND])).toEqual([SECOND]);
  });

  it("are none that another split still holds", () => {
    const other = { ...guide, sourcePath: "docs/other.md", partPaths: [FIRST] };
    expect(undone(["docs/other.md"], [guide, other])).toEqual([SECOND]);
  });

  it("take the parts of a part along", () => {
    const nested = { ...guide, sourcePath: FIRST, partPaths: ["docs/guide/first/deep.md"] };
    expect(undone([FIRST], [guide, nested])).toEqual([FIRST, SECOND, "docs/guide/first/deep.md"]);
  });
});
