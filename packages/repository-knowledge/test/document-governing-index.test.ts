import { expect, it } from "vitest";

import {
  documentsNamingFile,
  governingDocumentsFor,
  nearestGoverningDocumentsFor,
} from "../src/index.js";

const index = {
  documents: ["docs/convention.md", "docs/cli.md", "docs/upgrade.md", "docs/src.md"],
  entries: {
    "apps/": [0],
    "apps/cli/": [1],
    "apps/cli/src": [3],
    "apps/cli/src/upgrade.ts": [2],
  },
  truncated: [],
};

it("takes only the nearest level a document names, the path itself first", () => {
  expect(nearestGoverningDocumentsFor(index, "apps/cli/src/upgrade.ts")).toEqual([
    "docs/upgrade.md",
  ]);
  // A level is one key with or without its trailing slash.
  expect(nearestGoverningDocumentsFor(index, "apps/cli/src/other.ts")).toEqual(["docs/src.md"]);
  expect(nearestGoverningDocumentsFor(index, "apps/cli/test/a.test.ts")).toEqual(["docs/cli.md"]);
  expect(nearestGoverningDocumentsFor(index, "apps/cli")).toEqual(["docs/cli.md"]);
  expect(nearestGoverningDocumentsFor(index, "apps/web/a.ts")).toEqual(["docs/convention.md"]);
  expect(nearestGoverningDocumentsFor(index, "packages/x/a.ts")).toEqual([]);
  // Every level above stays available to the callers that need all of them.
  expect(governingDocumentsFor(index, "apps/cli/src/upgrade.ts")).toEqual([
    "docs/convention.md",
    "docs/cli.md",
    "docs/upgrade.md",
    "docs/src.md",
  ]);
});

it("gives only the documents that name the file itself, not a directory above it (ADR-1022)", () => {
  expect(documentsNamingFile(index, "apps/cli/src/upgrade.ts")).toEqual(["docs/upgrade.md"]);
  expect(documentsNamingFile(index, "apps/cli/src/other.ts")).toEqual([]);
  expect(documentsNamingFile(index, "packages/x/a.ts")).toEqual([]);
});

it("reads a folder named as a member every object has as any other folder", () => {
  for (const path of ["constructor/a.ts", "toString", "__proto__/a.ts"]) {
    expect(nearestGoverningDocumentsFor(index, path)).toEqual([]);
    expect(governingDocumentsFor(index, path)).toEqual([]);
  }
  const named = { ...index, entries: { ...index.entries, "constructor/a.ts": [1] } };
  expect(documentsNamingFile(named, "constructor/a.ts")).toEqual(["docs/cli.md"]);
});
