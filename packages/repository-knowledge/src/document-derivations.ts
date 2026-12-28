import { extractDocumentReferences, type DocumentReferenceReader } from "./document-references.js";
import { sha256 } from "./integrity.js";

/**
 * What a document came to, kept from one inspection of a repository to the next (ADR-1045). A
 * derivation is a pure function of its key: the key names every input, a text by its content hash.
 * So a kept value equals a computed one, and an edit computes only what its document reaches.
 */
export interface DocumentDerivations {
  /** The value of `kind` at `key`, computed only when no earlier inspection computed it. */
  derive<T>(kind: DocumentDerivationKind, key: string, compute: () => T): T;
  /**
   * Ends one inspection: what it did not ask for is dropped, so the values never outgrow the
   * documents the repository holds.
   */
  settle(): void;
}

export type DocumentDerivationKind = "concept_file" | "references";

/** Reads the references of a document, reusing what an earlier inspection read of the same bytes. */
export function documentReferenceReader(
  derivations: DocumentDerivations | undefined,
): DocumentReferenceReader {
  return ({ path, content }) => {
    const read = () => extractDocumentReferences({ path, content });
    return derivations?.derive("references", `${sha256(content)}\0${path}`, read) ?? read();
  };
}

/** An empty set of derivations. Its owner decides how long it lives. */
export function documentDerivations(): DocumentDerivations {
  let settled = new Map<string, unknown>();
  let asked = new Map<string, unknown>();
  return {
    derive<T>(kind: DocumentDerivationKind, key: string, compute: () => T): T {
      const name = `${kind}\0${key}`;
      const kept = asked.has(name) ? asked : settled;
      const value = kept.has(name) ? (kept.get(name) as T) : compute();
      asked.set(name, value);
      return value;
    },
    settle() {
      settled = asked;
      asked = new Map();
    },
  };
}
