import { describe, expect, it } from "vitest";

import { buildDocumentLinkWeb, documentLinksOf } from "../src/document-link-web.js";

const linksOf = (documents: readonly { path: string; content: string }[]) =>
  new Map(documents.map((document) => [document.path, documentLinksOf(document)]));

describe("document link web", () => {
  it("finds broken links and orphan canonical documents", () => {
    const documents = [
      {
        path: "docs/decisions/0002-new.md",
        content: "# New\n\nAmends: [ADR-0001](0001-old.md)\n\nSee [missing](0009-gone.md).\n",
      },
      { path: "docs/decisions/0001-old.md", content: "# Old\n\nNo back-link.\n" },
      {
        path: "docs/decisions/0003-linked.md",
        content: "# Linked\n\nAmends: [ADR-0001](0001-old.md)\n",
      },
      { path: "docs/index.md", content: "[New](decisions/0002-new.md)\n" },
      {
        path: "docs/decisions/0000-history.md",
        content: "---\nstatus: superseded\n---\n# History\n\n[gone](nowhere.md)\n",
      },
    ];
    const web = buildDocumentLinkWeb({
      documents: linksOf(documents),
      trackedPaths: new Set([
        ...documents.map((document) => document.path),
        "docs",
        "docs/decisions",
      ]),
      canonical: (path) => path.startsWith("docs/decisions/"),
      archiveScopes: ["docs/archive"],
    });
    expect(web.broken).toEqual([
      { path: "docs/decisions/0002-new.md", line: 5, target: "docs/decisions/0009-gone.md" },
    ]);
    expect(web.orphans).toEqual(["docs/decisions/0003-linked.md"]);
  });
});

describe("link web review cases", () => {
  it("spends no link bound on code references", () => {
    const codeReferences = Array.from(
      { length: 600 },
      (_, index) => `\`src/file-${index}.ts\``,
    ).join(" ");
    const documents = [
      { path: "docs/big.md", content: `# Big\n\n${codeReferences}\n\n[gone](gone.md)\n` },
    ];
    const web = buildDocumentLinkWeb({
      documents: linksOf(documents),
      trackedPaths: new Set(documents.map((document) => document.path)),
      canonical: () => false,
      archiveScopes: [],
    });
    // Code references no longer spend the link bound, so the broken link is still found.
    expect(web.broken).toEqual([{ path: "docs/big.md", line: 5, target: "docs/gone.md" }]);
    expect(web.truncated).toEqual([]);
  });
});
