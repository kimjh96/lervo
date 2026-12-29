import { expect, it } from "vitest";

import { namingDocuments } from "../src/index.js";

const FILE = "apps/cli/src/a.ts";
const placeIn = (content: string) => namingDocuments(FILE, ["docs/a.md"], () => content)[0]!.place;

it("gives the line where the part that names the file begins, and how it begins", () => {
  expect(placeIn(`# Title\n\nFirst line,\nthen \`${FILE}\` owns it.\n\nAnother part.\n`)).toEqual({
    line: 3,
    words: `First line, then \`${FILE}\` owns it.`,
  });
  // An item, a numbered item, and a table row are parts of their own; an item keeps its later lines.
  expect(placeIn(`Intro:\n- one\n- **Two.** Kept by\n  \`${FILE}\`.\n- three\n`)).toEqual({
    line: 3,
    words: `**Two.** Kept by \`${FILE}\`.`,
  });
  expect(placeIn(`1. one\n2. see ${FILE}\n3. three\n`)).toEqual({ line: 2, words: `see ${FILE}` });
  expect(placeIn(`| a | b |\n| - | - |\n| ${FILE} | c |\n`)).toEqual({
    line: 3,
    words: `${FILE} | c |`,
  });
  expect(placeIn(`## Where ${FILE} stands\nText.\n`)).toMatchObject({ line: 1 });
});

it("cuts long words whole characters at a time and leaves the line to the reader", () => {
  const { line, words } = placeIn(`${"가🙂".repeat(200)} ${FILE}\n`)!;
  expect(line).toBe(1);
  expect(words).toBe(`${"가🙂".repeat(79)}가…`);
});

it.each([
  ["a link from the document's folder", `[a](../../${FILE})`, true],
  ["a link from the root", `[a](/${FILE})`, true],
  ["a line of the file", `\`${FILE}:12\``, true],
  ["the end of a sentence", `See ${FILE}.`, true],
  ["a longer file name", `${FILE}x`, false],
  ["another ending", `${FILE}.snap`, false],
  ["the same path in another package", `packages/${FILE}`, false],
])("reads %s", (_, text, named) => {
  expect(placeIn(`${text}\n`) !== null).toBe(named);
});

it("takes the path's own characters as they are", () => {
  const read = () => "It is `src/(app)/[id]+x.ts`.\n";
  expect(namingDocuments("src/(app)/[id]+x.ts", ["docs/a.md"], read)[0]!.place?.line).toBe(1);
});

it("puts what holds now before the decisions, newest first, and keeps a document it cannot read", () => {
  const contents: Record<string, string> = {
    "docs/decisions/0009-a.md": `# ADR-0009: A\n\n${FILE}\n`,
    "docs/decisions/late/1010-b.md": `# ADR-1010: B\n\n${FILE}\n`,
    "docs/foundation/c.md": `# C\n\n${FILE}\n`,
    "docs/specifications/d.md": `# D\n\nNothing of it.\n`,
  };
  const asked = [
    "docs/decisions/0009-a.md",
    "docs/decisions/late/1010-b.md",
    "docs/decisions/0500-gone.md",
    "docs/foundation/c.md",
    "docs/specifications/d.md",
  ];
  expect(namingDocuments(FILE, asked, (path) => contents[path] ?? null)).toEqual([
    { path: "docs/foundation/c.md", place: { line: 3, words: FILE } },
    { path: "docs/specifications/d.md", place: null },
    { path: "docs/decisions/late/1010-b.md", place: { line: 3, words: FILE } },
    { path: "docs/decisions/0500-gone.md", place: null },
    { path: "docs/decisions/0009-a.md", place: { line: 3, words: FILE } },
  ]);
});
