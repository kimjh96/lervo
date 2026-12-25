import { sha256 } from "./integrity.js";
import { mapKnowledgeReads } from "./knowledge-read-scheduling.js";
import { readSafePublication } from "./repository-publication-files.js";
import type { StoredConcept, StoredValue } from "./store-reader.js";

/**
 * Control characters other than tab and line breaks. A search corpus refuses text that holds one,
 * and no search term does, so a query reads each as a space: once, when it reads the file.
 */
const UNSEARCHABLE_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Text as a search corpus takes it: each unsearchable character as a space. */
export function searchableText(text: string): string {
  return text.replace(UNSEARCHABLE_CHARACTERS, " ");
}

/** A publication's text as a query reads it. */
export interface PublicationText {
  /** The decoded text with each unsearchable character as a space. */
  content: string;
  contentHash: string;
  byteCount: number;
}

/** A concept's publication as the query holds it, with the concept file it was registered by. */
export interface KnowledgeQueryPublication extends PublicationText {
  file: string;
  concept: StoredConcept;
}

/** The publications a query reads, and the paths of those it asked for and could not read. */
export interface KnowledgeQueryPublications {
  publications: KnowledgeQueryPublication[];
  unread: string[];
}

/**
 * Fresh publication observations in the given order, with the existing per-file safety checks. A
 * publication `kept` returns text for is not read: the caller vouches that it reads the same.
 */
export async function readKnowledgeQueryPublications(
  root: string,
  concepts: readonly StoredValue<StoredConcept>[],
  maximumBytes: number,
  signal?: AbortSignal,
  kept?: (file: string, concept: StoredConcept) => PublicationText | undefined,
): Promise<KnowledgeQueryPublications> {
  const unread: string[] = [];
  const publications = await mapKnowledgeReads(
    concepts,
    async ({ file, value: concept }): Promise<KnowledgeQueryPublication | null> => {
      if (concept === null || concept.publicationStatus === "deprecated") return null;
      const text = kept?.(file, concept);
      if (text !== undefined) return { file, concept, ...text };
      try {
        const bytes = await readSafePublication(root, concept.path, maximumBytes);
        if (bytes === null) throw new TypeError("The publication could not be read safely.");
        return {
          file,
          concept,
          content: searchableText(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
          contentHash: sha256(bytes),
          byteCount: bytes.byteLength,
        };
      } catch {
        unread.push(concept.path);
        return null;
      }
    },
    signal,
  );
  return { publications: publications.filter((publication) => publication !== null), unread };
}
