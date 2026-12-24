export const structuralPublicationHeader = "<!-- lervo:generated repository-knowledge-v1 -->";
/** The first line of the ignore file generated beside the pages (ADR-0927). */
export const publicationIgnoreHeader = "# lervo:generated publication-ignore-v1";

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
  const folder = input.publicationRoot === "." ? "" : `${input.publicationRoot}/`;
  const header = input.path.endsWith(".md") ? structuralPublicationHeader : publicationIgnoreHeader;
  const headerLine = `${header}\n`;
  return (
    input.path.startsWith(folder) &&
    input.desiredContent.startsWith(headerLine) &&
    Buffer.from(input.currentContent.subarray(0, Buffer.byteLength(headerLine))).toString(
      "utf8",
    ) === headerLine
  );
}
