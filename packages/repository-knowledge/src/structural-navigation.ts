import { relative, resolve, sep } from "node:path";

import { documentConceptTitle } from "./document-concepts.js";
import type { RepositoryPublicationMessages } from "./publication-language.js";
import { structuralPublicationHeader } from "./structural-publication-ownership.js";
import type { RepositorySource } from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

/**
 * The generated pages that list a category's documents, split into pages and catalogs at the
 * policy's entry and byte limits.
 */

interface StructuralNavigationPage {
  path: string;
  mediaType: "text/markdown";
  content: string;
}

/** The longest document title a navigation line shows. */
const NAVIGATION_TITLE_LENGTH = 160;

/** The relative link from one repository page to a repository path. */
export function markdownLink(indexPath: string, target: string): string {
  const from = resolve("/repository", indexPath, "..");
  const to = resolve("/repository", target);
  return relative(from, to).split(sep).join("/").split("/").map(encodeURIComponent).join("/");
}

function categoryPublication(input: {
  title: string;
  lines: string[];
  messages: RepositoryPublicationMessages;
}): string {
  return [
    structuralPublicationHeader,
    `# ${input.title}`,
    "",
    `> ${input.messages.generatedNavigation}`,
    "",
    ...input.lines,
    "",
  ].join("\n");
}

function sourceNavigationLine(
  path: string,
  source: RepositorySource,
  language: string,
  messages: RepositoryPublicationMessages,
  historical: boolean,
): string {
  const title = documentConceptTitle(source, language, messages.sourceTitleFallback).slice(
    0,
    NAVIGATION_TITLE_LENGTH,
  );
  const label = historical ? ` — ${messages.historicalLabel}` : "";
  return `- [${title}](${markdownLink(path, source.path)}) — \`${source.path}\`${label}`;
}

function assertNavigationBound(path: string, content: string, maxBytes: number): void {
  if (Buffer.byteLength(content) > maxBytes) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_limit_exceeded",
      `${path} navigation publication exceeds the policy byte limit.`,
    );
  }
}

export function categoryPublications(input: {
  label: string;
  slug: string;
  path: string;
  sources: RepositorySource[];
  messages: RepositoryPublicationMessages;
  maxEntries: number;
  maxBytes: number;
  language: string;
  historical: boolean;
}): StructuralNavigationPage[] {
  const direct = categoryPublication({
    title: input.label,
    lines: input.sources.map((source) =>
      sourceNavigationLine(input.path, source, input.language, input.messages, input.historical),
    ),
    messages: input.messages,
  });
  if (input.sources.length <= input.maxEntries && Buffer.byteLength(direct) <= input.maxBytes) {
    return [{ path: input.path, mediaType: "text/markdown", content: direct }];
  }

  const pages: Array<{ path: string; content: string; count: number }> = [];
  const pagePath = (number: number): string =>
    `${input.path.slice(0, -3)}/page-${String(number).padStart(3, "0")}.md`;
  const page = (number: number, lines: string[]): string =>
    categoryPublication({
      title: `${input.label} — ${input.messages.page} ${number}`,
      lines,
      messages: input.messages,
    });
  let lines: string[] = [];
  // Every line adds its own bytes and one line break to the page that holds none, so a page's size
  // is a running sum: writing the page again for each document costs the page's length squared.
  let bytes = Buffer.byteLength(page(1, []));
  const publishPage = (): void => {
    if (lines.length === 0) return;
    const number = pages.length + 1;
    const path = pagePath(number);
    const content = page(number, lines);
    assertNavigationBound(path, content, input.maxBytes);
    pages.push({ path, content, count: lines.length });
    lines = [];
    bytes = Buffer.byteLength(page(number + 1, []));
  };
  for (const source of input.sources) {
    // Pages share one directory, so a document's line is the same on whichever page it lands.
    const line = sourceNavigationLine(
      pagePath(pages.length + 1),
      source,
      input.language,
      input.messages,
      input.historical,
    );
    const added = Buffer.byteLength(line) + 1;
    if (lines.length > 0 && (lines.length + 1 > input.maxEntries || bytes + added > input.maxBytes))
      publishPage();
    lines.push(line);
    bytes += added;
  }
  publishPage();

  const pageLines = (path: string, values: typeof pages): string[] =>
    values.map(
      (page, index) =>
        `- [${input.messages.page} ${index + 1}](${markdownLink(path, page.path)}) — ${input.messages.itemCount(page.count, "document")}`,
    );
  let rootLines = pageLines(input.path, pages);
  let rootContent = categoryPublication({
    title: input.label,
    lines: rootLines,
    messages: input.messages,
  });
  const catalogs: Array<{ path: string; content: string; count: number }> = [];
  if (rootLines.length > input.maxEntries || Buffer.byteLength(rootContent) > input.maxBytes) {
    for (let offset = 0; offset < pages.length; offset += input.maxEntries) {
      const values = pages.slice(offset, offset + input.maxEntries);
      const catalogNumber = catalogs.length + 1;
      const catalogPath = `${input.path.slice(0, -3)}/catalog-${String(catalogNumber).padStart(3, "0")}.md`;
      const content = categoryPublication({
        title: `${input.label} — ${input.messages.catalog} ${catalogNumber}`,
        lines: values.map(
          (page, index) =>
            `- [${input.messages.page} ${offset + index + 1}](${markdownLink(catalogPath, page.path)}) — ${input.messages.itemCount(page.count, "document")}`,
        ),
        messages: input.messages,
      });
      assertNavigationBound(catalogPath, content, input.maxBytes);
      catalogs.push({
        path: catalogPath,
        content,
        count: values.reduce((total, value) => total + value.count, 0),
      });
    }
    rootLines = catalogs.map(
      (catalog, index) =>
        `- [${input.messages.catalog} ${index + 1}](${markdownLink(input.path, catalog.path)}) — ${input.messages.itemCount(catalog.count, "document")}`,
    );
    rootContent = categoryPublication({
      title: input.label,
      lines: rootLines,
      messages: input.messages,
    });
  }
  assertNavigationBound(input.path, rootContent, input.maxBytes);
  return [
    { path: input.path, mediaType: "text/markdown", content: rootContent },
    ...catalogs.map(({ path, content }) => ({
      path,
      mediaType: "text/markdown" as const,
      content,
    })),
    ...pages.map(({ path, content }) => ({ path, mediaType: "text/markdown" as const, content })),
  ];
}
