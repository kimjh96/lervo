import { describe, expect, it } from "vitest";

import { buildDocumentLinkWeb, documentLinksOf } from "../src/document-link-web.js";

const linked = (
  documents: readonly { path: string; content: string; historical?: boolean }[],
  role = "canonical_documents",
) =>
  new Map(
    documents.map(({ historical = false, ...document }) => [
      document.path,
      { role, historical, links: documentLinksOf(document) },
    ]),
  );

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
        content: "# History\n\n[gone](nowhere.md)\n\n[linked](0003-linked.md)\n",
        historical: true,
      },
    ];
    const web = buildDocumentLinkWeb({
      documents: linked(documents),
      exists: (path) => documents.some((document) => document.path === path),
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
      documents: linked(documents),
      exists: (path) => documents.some((document) => document.path === path),
    });
    // Code references no longer spend the link bound, so the broken link is still found.
    expect(web.broken).toEqual([{ path: "docs/big.md", line: 5, target: "docs/gone.md" }]);
    expect(web.truncated).toEqual([]);
    expect(
      buildDocumentLinkWeb({ documents: linked(documents, "other"), exists: () => true }),
    ).toEqual({ documentCount: 1, linkCount: 1, broken: [], orphans: [], truncated: [] });
  });
});
