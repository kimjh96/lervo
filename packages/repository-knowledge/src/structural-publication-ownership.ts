import { isRootEntrypoint } from "./recorded-entrypoints.js";

export const structuralPublicationHeader = "<!-- lervo:generated repository-knowledge-v1 -->";
/** The first line of the ignore file generated beside the pages (ADR-0927). */
export const publicationIgnoreHeader = "# lervo:generated publication-ignore-v1";

/** Whether a file's text begins with the line `header`; the first bytes of the file are enough. */
export function beginsWithHeaderLine(content: Uint8Array, header: string): boolean {
  const line = Buffer.from(`${header}\n`);
  return Buffer.from(content.subarray(0, line.byteLength)).equals(line);
}

/**
 * Whether the first line of the file at `path` can make it a Lervo page: a Markdown file under the
 * publication root. A root entrypoint is Lervo's by its recorded bytes instead (ADR-0975).
 */
export function holdsPublicationPage(path: string, publicationRoot: string): boolean {
  return (
    path.endsWith(".md") && path.startsWith(rootPrefix(publicationRoot)) && !isRootEntrypoint(path)
  );
}

/**
 * A structural publication page, or the ignore file beside the pages, under the configured
 * publication root is a rebuildable projection while its first line is still the Lervo generated
 * header. Removing that header transfers ownership to the user, so such bytes are never replaced
 * automatically.
 */
export function isRegeneratableStructuralPublication(input: {
  path: string;
  publicationRoot: string;
  currentContent: Uint8Array;
  desiredContent: string;
}): boolean {
  const header = input.path.endsWith(".md") ? structuralPublicationHeader : publicationIgnoreHeader;
  return (
    input.path.startsWith(rootPrefix(input.publicationRoot)) &&
    input.desiredContent.startsWith(`${header}\n`) &&
    beginsWithHeaderLine(input.currentContent, header)
  );
}

function rootPrefix(publicationRoot: string): string {
  return publicationRoot === "." ? "" : `${publicationRoot}/`;
}
