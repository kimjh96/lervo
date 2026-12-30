// Whether bytes read now would be decided as a scan decided the ones it read.
import type { ScannedBytesCheck } from "./scan-moved-files.js";
import { fileReading, type RepositoryFileReading } from "./scanner-file-source.js";
import {
  beginsWithHeaderLine,
  holdsPublicationPage,
  structuralPublicationHeader,
} from "./structural-publication-ownership.js";
import type { RepositorySource } from "./types.js";

/** Why a scan kept no text of bytes it read. */
const NOT_TEXT_REASONS: ReadonlySet<string | undefined> = new Set<
  NonNullable<RepositoryFileReading["notText"]>
>(["binary_content", "invalid_utf8"]);

/**
 * Judges bytes against what the scan kept of a file. Text and an opaque resource keep a hash. Bytes
 * that are no text keep only why, and the scan holds nothing else of them. A walked file that is no
 * source is a page the scan left out by its first line (ADR-1014).
 */
export function scannedBytesCheck(
  sources: readonly RepositorySource[],
  publicationRoot: string,
): ScannedBytesCheck {
  let scanned: Map<string, RepositorySource> | undefined;
  return (path, bytes) => {
    scanned ??= new Map(sources.map((source) => [source.path, source]));
    const source = scanned.get(path);
    const page =
      holdsPublicationPage(path, publicationRoot) &&
      beginsWithHeaderLine(Buffer.from(bytes), structuralPublicationHeader);
    if (source === undefined || page) return source === undefined && page;
    const { contentHash, notText } = fileReading(bytes);
    if (source.contentHash !== null) return contentHash === source.contentHash;
    // Another reason is one that the path and the size decide, whatever the bytes are.
    return notText === source.reason || !NOT_TEXT_REASONS.has(source.reason);
  };
}
