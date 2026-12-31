import { relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

import { repositoryPublicationMessages } from "../src/publication-language.js";
import { categoryPublications, markdownLink } from "../src/structural-navigation.js";
import type { RepositorySource } from "../src/types.js";

const messages = repositoryPublicationMessages("en");

function sources(count: number): RepositorySource[] {
  return Array.from(
    { length: count },
    (_, index) => ({ path: `docs/guides/d-${index}.md` }) as RepositorySource,
  );
}

/** Titles that differ in length and hold characters of one, two, and three bytes. */
function titleOf({ path }: RepositorySource): string {
  const index = Number(/\d+/u.exec(path)![0]);
  return `${"é".repeat(index % 7)}${"—".repeat(index % 3)} Document ${index}`.trim();
}

function publish(input: { count: number; maxEntries: number; maxBytes: number }) {
  return categoryPublications({
    label: "Guides",
    slug: "guides",
    path: "docs/knowledge/guides.md",
    sources: sources(input.count),
    messages,
    maxEntries: input.maxEntries,
    maxBytes: input.maxBytes,
    titleOf,
    historical: false,
  });
}

const listed = (content: string): string[] =>
  content.split("\n").filter((line) => line.startsWith("- ["));
const documentPages = (pages: ReturnType<typeof publish>) =>
  pages.filter((page) => /\/page-\d+\.md$/u.test(page.path));

describe("category publications", () => {
  it("keeps one page exactly at the entry and byte limits, and splits one past either", () => {
    const whole = publish({ count: 9, maxEntries: 9, maxBytes: 100_000 });
    expect(whole).toHaveLength(1);
    const bytes = Buffer.byteLength(whole[0]!.content);
    expect(publish({ count: 9, maxEntries: 9, maxBytes: bytes })).toEqual(whole);
    expect(documentPages(publish({ count: 9, maxEntries: 9, maxBytes: bytes - 1 }))).toHaveLength(
      2,
    );
    expect(documentPages(publish({ count: 9, maxEntries: 8, maxBytes: 100_000 }))).toHaveLength(2);
  });

  it("fills every page up to the byte limit and never past it, listing each document once", () => {
    const every = listed(publish({ count: 120, maxEntries: 500, maxBytes: 1_000_000 })[0]!.content);
    for (let maxBytes = 900; maxBytes < 1_000; maxBytes += 1) {
      const pages = documentPages(publish({ count: 120, maxEntries: 30, maxBytes }));
      const lines = pages.map((page) => listed(page.content));
      expect(lines.flat()).toHaveLength(120);
      expect(lines.flat().map((line) => line.replaceAll("../", ""))).toEqual(
        every.map((line) => line.replaceAll("../", "")),
      );
      pages.forEach((page, index) => {
        const bytes = Buffer.byteLength(page.content);
        expect(bytes).toBeLessThanOrEqual(maxBytes);
        const next = lines[index + 1]?.[0];
        // The next page's first document did not fit here.
        if (next !== undefined && lines[index]!.length < 30)
          expect(bytes + Buffer.byteLength(next) + 1).toBeGreaterThan(maxBytes);
      });
    }
  });

  it("refuses a document whose line alone passes the byte limit, naming the page it would open", () => {
    const refusal = (page: string) =>
      `docs/knowledge/guides/${page}.md navigation publication exceeds the policy byte limit.`;
    expect(() => publish({ count: 3, maxEntries: 1, maxBytes: 150 })).toThrow(refusal("page-001"));
    const [first] = documentPages(publish({ count: 2, maxEntries: 1, maxBytes: 1_000 }));
    // Document 1 has a longer title than document 0, so only the second page is too small.
    const maxBytes = Buffer.byteLength(first!.content);
    expect(() => publish({ count: 2, maxEntries: 1, maxBytes })).toThrow(refusal("page-002"));
  });
});

it("links a page to every path as resolving both does", () => {
  const paths = [
    ...["index.md", "docs/knowledge/index.md", "docs/knowledge/guides/page-001.md", "docs/a b.md"],
    ...[
      "docs/\ud55c\uae00.md",
      "docs/knowledge",
      "docs",
      "docsy/a.md",
      ".github/x#1.md",
      "a/.../b.md",
    ],
    ...["docs/../a.md", "./a.md", "docs//a.md", "../a.md", "a/.", "a/..", "/a.md", "docs/", ""],
  ];
  for (const page of paths)
    for (const target of paths) {
      const resolved = relative(resolve("/repository", page, ".."), resolve("/repository", target));
      const link = resolved.split(sep).map(encodeURIComponent).join("/");
      expect([page, target, markdownLink(page, target)]).toEqual([page, target, link]);
    }
});
