import { documentConceptId, documentConceptTitle, isConceptDocument } from "./document-concepts.js";
import type { ReadConcept } from "./prepared-concept-reads.js";
import { observedOnlySource } from "./scan-retention.js";
import type { StoredConcept, StoredValue } from "./store-reader.js";
import type { RepositoryKnowledgeScan, RepositorySourceUnitIdentity } from "./types.js";

/** The concepts a query searches, and the registrations it does not. */
export interface CurrentDocumentConcepts {
  /** The registered ones in the order they were given, then the derived ones in the scan's. */
  concepts: ReadConcept[];
  /** The concepts whose registration yielded to the document that has their identity now. */
  yieldedConceptIds: string[];
}

/**
 * The concepts a query searches (ADR-0906): every registered one, and one for each current
 * document that no concept file registers. Registration only adds what it holds, such as a
 * deprecation; a repository whose knowledge was last compiled long ago is searched as it is now.
 *
 * An identity belongs to the path the scan gives it, so a registration that still names a moved
 * document's earlier path yields to the document at its current one.
 */
export function currentDocumentConcepts(input: {
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  stored: readonly StoredValue<StoredConcept>[];
  language: string;
  fallbackTitle: string;
}): CurrentDocumentConcepts {
  const { scan } = input;
  const documents = scan.sources
    .filter(
      (source) =>
        source.status === "included" && !observedOnlySource(source) && isConceptDocument(source),
    )
    .map((source) => ({
      source,
      conceptId: documentConceptId(scan.projectId, source.sourceId),
    }));
  const currentPaths = new Map(documents.map(({ source, conceptId }) => [conceptId, source.path]));
  const registered: StoredValue<StoredConcept>[] = [];
  const yieldedConceptIds: string[] = [];
  for (const registration of input.stored) {
    const { value } = registration;
    const current = value === null ? undefined : currentPaths.get(value.conceptId);
    if (value === null || current === undefined || current === value.path)
      registered.push(registration);
    else yieldedConceptIds.push(value.conceptId);
  }
  const registeredPaths = new Set(registered.flatMap(({ value }) => (value ? [value.path] : [])));
  const fileUnits = new Map(
    scan.units
      .filter((unit) => unit.unitKind === "file")
      .map((unit) => [unit.sourceId, unit.unitVersionId]),
  );
  const unregistered = documents
    .filter(({ source }) => !registeredPaths.has(source.path))
    .map(({ source, conceptId }) =>
      derivedDocumentConcept({
        path: source.path,
        conceptId,
        fileUnitVersionId: fileUnits.get(source.sourceId),
        language: input.language,
        fallbackTitle: input.fallbackTitle,
      }),
    );
  return { concepts: [...registered, ...unregistered], yieldedConceptIds };
}

/** The concept a current document is searched by while no concept file registers it. */
export function derivedDocumentConcept(input: {
  path: string;
  conceptId: string;
  fileUnitVersionId: string | undefined;
  language: string;
  fallbackTitle: string;
}): ReadConcept & { stamp: string; value: StoredConcept } {
  const { path, conceptId, fileUnitVersionId: unit, language } = input;
  return {
    file: path,
    // With the path, everything below follows from the identity and the unit version.
    stamp: `document:${conceptId}:${unit ?? ""}`,
    value: {
      schemaVersion: 1,
      conceptId,
      // The name alone; the title a hit shows is judged from the text the query reads.
      title: documentConceptTitle({ path, firstHeading: null }, language, input.fallbackTitle),
      path,
      ownership: "user",
      publicationStatus: "stable",
      publicationLanguage: language,
      sourceUnitVersionIds: unit === undefined ? [] : [unit],
      assurance: "unreviewed",
      freshness: "current",
    },
  };
}
