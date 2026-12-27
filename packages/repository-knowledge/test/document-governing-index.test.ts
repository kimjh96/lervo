import { expect, it } from "vitest";

import {
  buildRelationWeb,
  documentsLeftOutAt,
  documentsNamingFile,
  governingDocumentsFor,
  governingIndexFromRelationWeb,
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

const FILE = "src/a.ts";

function indexOf(
  documents: { path: string; role: string; content?: string }[],
  recordRoots: string[] = ["docs/evidence", "docs/decisions"],
  file = FILE,
) {
  const { web } = buildRelationWeb({
    documents: documents.map((document) => ({ content: `\`${file}\`\n`, ...document })),
    trackedFiles: [...documents.map(({ path }) => path), file],
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: [],
    observedRevision: null,
  });
  return governingIndexFromRelationWeb(web, recordRoots);
}

it("lets a current document govern the file it names in whatever folder it stands (ADR-1023)", () => {
  const paths = ["dated/notes/plan.md", "docs/flat.md", "packages/x/README.md"];
  const built = indexOf(paths.map((path) => ({ path, role: "other_documents" })));
  expect(documentsNamingFile(built, FILE)).toEqual(paths);
  expect(documentsLeftOutAt(built, FILE)).toEqual([]);
});

it("leaves a document out only for a declared reason, and keeps the reason", () => {
  const built = indexOf([
    // Declared canon governs even under a record root, as decision records do.
    { path: "docs/decisions/0001-a.md", role: "canonical_documents" },
    { path: "docs/evidence/1.md", role: "other_documents" },
    { path: "docs/evidence/2.md", role: "other_documents" },
    { path: "docs/evidence/3.md", role: "other_documents" },
    // A folder whose name only starts like a record root is not one.
    { path: "docs/evidence-rules/4.md", role: "other_documents" },
    {
      path: "docs/old.md",
      role: "other_documents",
      content: `---\nstatus: superseded\n---\n\`${FILE}\`\n`,
    },
    { path: "docs/roadmap/x.md", role: "canonical_documents" },
    { path: ".agents/skills/s/SKILL.md", role: "portable_skills" },
  ]);
  expect(documentsNamingFile(built, FILE)).toEqual([
    "docs/decisions/0001-a.md",
    "docs/evidence-rules/4.md",
  ]);
  const left = documentsLeftOutAt(built, FILE);
  expect(Object.fromEntries(left.map(({ reason, ...kept }) => [reason, kept]))).toEqual({
    record: { count: 3, documents: ["docs/evidence/1.md", "docs/evidence/2.md"] },
    historical: { count: 1, documents: ["docs/old.md"] },
    roadmap: { count: 1, documents: ["docs/roadmap/x.md"] },
    skill: { count: 1, documents: [".agents/skills/s/SKILL.md"] },
  });
  expect(documentsLeftOutAt(built, "src/other.ts")).toEqual([]);
});

it("never lets other documents push declared canon over the bound of one path", () => {
  const others = Array.from({ length: 17 }, (_, item) => ({
    path: `a/${String(item).padStart(2, "0")}.md`,
    role: "other_documents",
  }));
  const built = indexOf([...others, { path: "docs/z.md", role: "canonical_documents" }]);
  const named = documentsNamingFile(built, FILE);
  expect(named).toHaveLength(16);
  expect(named[0]).toBe("docs/z.md");
  expect(documentsLeftOutAt(built, FILE)).toEqual([
    { reason: "path_full", count: 2, documents: ["a/15.md", "a/16.md"] },
  ]);
});

it("reads an index stored before the reasons were kept as having none", () => {
  expect(documentsLeftOutAt(index, "apps/cli/src/upgrade.ts")).toEqual([]);
});

it("reads a folder named as a member every object has as any other folder", () => {
  for (const path of ["constructor/a.ts", "toString", "__proto__/a.ts"]) {
    expect(nearestGoverningDocumentsFor(index, path)).toEqual([]);
    expect(governingDocumentsFor(index, path)).toEqual([]);
  }
  const named = { ...index, entries: { ...index.entries, "constructor/a.ts": [1] } };
  expect(documentsNamingFile(named, "constructor/a.ts")).toEqual(["docs/cli.md"]);
});

it("builds a path named as a member every object has as any other path", () => {
  for (const file of ["constructor", "__proto__"]) {
    const path = `${file}/a.ts`;
    const built = indexOf(
      [
        { path: "docs/a.md", role: "other_documents", content: `\`${path}\` \`${file}/\`\n` },
        { path: "docs/evidence/1.md", role: "other_documents", content: `\`${path}\`\n` },
      ],
      undefined,
      path,
    );
    expect(documentsNamingFile(built, path)).toEqual(["docs/a.md"]);
    expect(documentsLeftOutAt(built, path)).toEqual([
      { reason: "record", count: 1, documents: ["docs/evidence/1.md"] },
    ]);
  }
  expect(documentsLeftOutAt(indexOf([]), "constructor")).toEqual([]);
});
