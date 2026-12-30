import { expect, it } from "vitest";

import { documentText, namingDocuments, partsNaming } from "../src/index.js";

const FILE = "apps/cli/src/a.ts";
const placeIn = (content: string) =>
  namingDocuments(FILE, ["docs/a.md"], () => documentText(content), 1).first[0]!.place;

it("gives the line that names the file, and the words of its part around the name", () => {
  expect(placeIn(`# Title\n\nFirst line,\nthen \`${FILE}\` owns it.\n\nAnother part.\n`)).toEqual({
    line: 4,
    words: `First line, then \`${FILE}\` owns it.`,
  });
  // An item, a numbered item, and a table row are parts of their own; an item keeps its later lines.
  expect(placeIn(`Intro:\n- one\n- **Two.** Kept by\n  \`${FILE}\`.\n- three\n`)).toEqual({
    line: 4,
    words: `Kept by \`${FILE}\`.`,
  });
  expect(placeIn(`1. one\n2. see ${FILE}\n3. three\n`)).toEqual({ line: 2, words: `see ${FILE}` });
  expect(placeIn(`| a | b |\n| - | - |\n| ${FILE} | c |\n`)).toEqual({
    line: 3,
    words: `${FILE} | c |`,
  });
  expect(placeIn(`## Where ${FILE} stands\nText.\n`)).toMatchObject({ line: 1 });
});

it("points at the name in a long wrapped paragraph and begins at its own sentence", () => {
  const other = Array.from({ length: 150 }, (_, at) => `line ${at} speaks of something else`);
  expect(
    placeIn([...other, `at last. Never edit`, `\`${FILE}\` by`, `hand. More.`, ""].join("\n")),
  ).toEqual({ line: 152, words: `Never edit \`${FILE}\` by hand. More.` });
  // One line of a list of files in a code fence.
  const files = Array.from({ length: 60 }, (_, at) => `apps/cli/src/z${at}.ts`);
  const listed = placeIn(["```text", ...files, FILE, "```", ""].join("\n"))!;
  expect(listed.line).toBe(62);
  expect(listed.words).toContain(`apps/cli/src/z59.ts ${FILE}`);
});

it("keeps the name in the words, cut whole characters at a time on both sides", () => {
  const { line, words } = placeIn(`${"가🙂".repeat(200)} ${FILE} ${"나🙂".repeat(200)}\n`)!;
  expect(line).toBe(1);
  expect(words).toBe(`…🙂${"가🙂".repeat(40)} ${FILE} ${"나🙂".repeat(29)}…`);
  expect([...words].length).toBeLessThanOrEqual(160);
});

it("finds the name behind a longer path that holds it", () => {
  expect(placeIn(`packages/${FILE} and ${FILE}x\n\nKeep ${FILE} small.\n`)).toEqual({
    line: 3,
    words: `Keep ${FILE} small.`,
  });
  expect(placeIn(`See ${FILE}x, not ${FILE}.\n`)).toMatchObject({ line: 1 });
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
  const read = () => documentText("It is `src/(app)/[id]+x.ts`.\n");
  expect(namingDocuments("src/(app)/[id]+x.ts", ["docs/a.md"], read, 1).first[0]!.place?.line).toBe(
    1,
  );
});

it("puts what holds now before the decisions, newest first, and keeps a document it cannot read", () => {
  const contents: Record<string, string> = {
    "docs/decisions/0009-a.md": `# ADR-0009: A\n\n${FILE}\n`,
    "docs/decisions/late/1010-b.md": `# ADR-1010: B\n\n${FILE}\n`,
    "docs/foundation/c.md": `# C\n\n${FILE}\n`,
    "docs/specifications/d.md": `# D\n\nNothing of it.\n`,
  };
  const read = (path: string) =>
    contents[path] === undefined ? null : documentText(contents[path]);
  const asked = [
    "docs/decisions/0009-a.md",
    "docs/decisions/late/1010-b.md",
    "docs/decisions/0500-gone.md",
    "docs/foundation/c.md",
    "docs/specifications/d.md",
  ];
  expect(namingDocuments(FILE, asked, read, 3)).toEqual({
    first: [
      { path: "docs/foundation/c.md", place: { line: 3, words: FILE } },
      { path: "docs/specifications/d.md", place: null },
      { path: "docs/decisions/late/1010-b.md", place: { line: 3, words: FILE } },
    ],
    others: ["docs/decisions/0500-gone.md", "docs/decisions/0009-a.md"],
  });
});

it("counts lines once and finds each file's own line in one text", () => {
  const files = ["src/a.ts", "src/b.ts", "src/c.ts"];
  const text = documentText(`${files[0]}\n\n${files[1]}\r\n${files[2]}`);
  const lines = files.map((file) => namingDocuments(file, ["a.md"], () => text, 1).first[0]!.place);
  expect(lines.map((place) => place?.line)).toEqual([1, 3, 4]);
});

it("gives the whole of every part that names the file, with the line that does", () => {
  const text = `Start.\nNow \`${FILE}\` owns\nit.\n\n- ${FILE}x\n- ${FILE} is\n  one.\n- other\n`;
  expect(partsNaming(text, FILE)).toEqual([
    { text: `Start.\nNow \`${FILE}\` owns\nit.`, line: `Now \`${FILE}\` owns`, says: true },
    { text: `- ${FILE} is\n  one.`, line: `- ${FILE} is`, says: true },
  ]);
  expect(partsNaming("Nothing.\n", FILE)).toEqual([]);
});

it("ends a part at a heading or a table row, however close they stand", () => {
  const row = `| ${FILE} | Owns it. |`;
  const text = `# Title\nIt is ${FILE}.\n${row}\n| b | c |\nAnd ${FILE}\nagain.\n## ${FILE} alone\nWords.\n`;
  expect(partsNaming(text, FILE).map((part) => part.text)).toEqual([
    `It is ${FILE}.`,
    row,
    `And ${FILE}\nagain.`,
    `## ${FILE} alone`,
  ]);
});

it("finds a long part whole, past what a place's words hold", () => {
  const lines = Array.from({ length: 20 }, (_, at) => `Line ${at} of a wrapped paragraph.`);
  const text = [...lines, `It names ${FILE}.`, ...lines].join("\n");
  expect(partsNaming(`Before.\n\n${text}\n\nAfter.\n`, FILE)[0]?.text).toBe(text);
});

it.each([
  ["a sentence", `Only \`${FILE}\` opens the store.`, true],
  ["a table row", `| \`${FILE}\` | Opens the store. |`, true],
  ["a table row of names", `| \`${FILE}\` | \`dist/store.js\` |`, true],
  ["a table row of the path alone", `| \`${FILE}\` |  |`, false],
  ["a heading", `## What \`${FILE}\` opens`, false],
  ["an item that introduces others", `- \`${FILE}\` has two rules:`, false],
  ["an item that introduces others in bold", `- **\`${FILE}\` has two rules:**`, false],
  ["a path alone", `- \`${FILE}\``, false],
  ["a bare path", FILE, false],
  ["paths alone", `- \`${FILE}\`, [the other](../src/b.ts)`, false],
])("tells whether %s says something of the file", (_what, part, says) => {
  expect(partsNaming(part, FILE)).toMatchObject([{ says }]);
});
