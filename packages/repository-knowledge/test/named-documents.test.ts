import { expect, it } from "vitest";

import { documentsNamedIn } from "../src/named-documents.js";

const paths = [
  "README.md",
  "docs/README.md",
  "docs/a/rules.md",
  "docs/b/rules.md",
  "docs/a/turns.md",
];

it("finds a document by its file name, the end of its path, or its whole path", () => {
  expect(documentsNamedIn("turns.md를 고쳐요, then `b/rules.md`.", paths)).toEqual([
    "docs/a/turns.md",
    "docs/b/rules.md",
  ]);
  expect(documentsNamedIn("see ./docs/a/rules.md#order and docs/a/rules.md", paths)).toEqual([
    "docs/a/rules.md",
  ]);
});

it("decides nothing from a name several documents share, unless it is one whole path", () => {
  expect(documentsNamedIn("rules.md", paths)).toEqual([]);
  expect(documentsNamedIn("README.md", paths)).toEqual(["README.md"]);
});

it("takes no document from other words, extensions, or unknown names", () => {
  expect(
    documentsNamedIn("turns a/turns turns.mdc turns.md-old s.md missing.md .md", paths),
  ).toEqual([]);
});
