import { describe, expect, it } from "vitest";

import {
  documentNormalizationSplit,
  partsOfUndoneSplits,
  sha256,
  type DocumentNormalizationSplit,
  type SplitSourceState,
} from "../src/index.js";

const INDEX = "# Guide\n\n- [First](guide/first.md)\n- [Second](guide/second.md)\n";
const FIRST = "docs/guide/first.md";
const SECOND = "docs/guide/second.md";
const guide: DocumentNormalizationSplit = {
  sourcePath: "docs/guide.md",
  sourceOutputHash: sha256(INDEX),
  partPaths: [FIRST, SECOND],
};
const undone = (
  sources: Record<string, SplitSourceState>,
  splits: DocumentNormalizationSplit[] = [guide],
  parts = splits.flatMap((split) => split.partPaths),
) => [
  ...partsOfUndoneSplits({
    splits,
    parts: new Set(parts),
    source: (path) => sources[path] ?? "left",
  }),
];

describe("the split a normalization record describes", () => {
  const output = (path: string) => `  - contentHash: ${sha256(path)}\n    path: ${path}\n`;

  it("names the source, the hash the split gave it, and the other outputs", () => {
    expect(
      documentNormalizationSplit(
        `sourcePath: docs/guide.md\noutputs:\n${output("docs/guide.md")}${output(FIRST)}`,
      ),
    ).toEqual({
      sourcePath: "docs/guide.md",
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

describe("the parts of undone splits", () => {
  it("lets go of every part once the source has other text that links to none", () => {
    expect(undone({ "docs/guide.md": { text: "# Guide\n\nThe whole text again.\n" } })).toEqual([
      FIRST,
      SECOND,
    ]);
  });

  it.each<[string, SplitSourceState]>([
    ["the source is as the split wrote it", { text: INDEX }],
    ["the source changed and links to one part", { text: "# New\n\n[First](guide/first.md)\n" }],
    ["nothing shows that a commit undid the split", "left"],
  ])("holds every part while %s", (_, source) => {
    expect(undone({ "docs/guide.md": source })).toEqual([]);
  });

  it("holds the parts of a source that links to none, as the split itself wrote it", () => {
    const text = "# Guide\n\nThe parts are in the folder.\n";
    expect(
      undone({ "docs/guide.md": { text } }, [{ ...guide, sourceOutputHash: sha256(text) }]),
    ).toEqual([]);
  });

  it("lets go of every part when a commit removed the source", () => {
    expect(undone({ "docs/guide.md": "undone" })).toEqual([FIRST, SECOND]);
  });

  it("names only the asked paths", () => {
    expect(undone({ "docs/guide.md": "undone" }, [guide], [SECOND])).toEqual([SECOND]);
  });

  it("holds a part that another split still holds", () => {
    const other = { sourcePath: "docs/other.md", sourceOutputHash: null, partPaths: [FIRST] };
    expect(
      undone(
        { "docs/guide.md": "undone", "docs/other.md": { text: "[First](guide/first.md)\n" } },
        [guide, other],
      ),
    ).toEqual([SECOND]);
  });

  it("lets go of the parts of a part it let go", () => {
    const nested = {
      sourcePath: FIRST,
      sourceOutputHash: null,
      partPaths: ["docs/guide/first/deep.md"],
    };
    const sources = {
      "docs/guide.md": { text: "# Guide\n" },
      [FIRST]: { text: "[Deep](first/deep.md)\n" },
    };
    expect(undone(sources, [guide, nested])).toEqual([FIRST, SECOND, "docs/guide/first/deep.md"]);
  });
});
