import { describe, expect, it } from "vitest";

import { currentDocumentConcepts } from "../src/current-document-concepts.js";
import { documentConceptId } from "../src/document-concepts.js";
import { scannedSources } from "../src/searched-sources.js";
import type { StoredConcept, StoredValue } from "../src/store-reader.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "../src/types.js";
import {
  reportedUnsearchedDocuments,
  unsearchedDocuments,
  withDocumentsLeftOut,
} from "../src/unsearched-documents.js";

type Scan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

const projectId = "prj_documentconcepts";

/** A scan of documents, each given as its source ID and path, with one file unit per document. */
function scanOf(
  documents: { sourceId: string; path: string; unit?: string; more?: Partial<RepositorySource> }[],
): Scan {
  return {
    projectId,
    sources: documents.map(({ sourceId, path, more }) => ({
      sourceId,
      path,
      kind: "documentation",
      status: "included",
      ...more,
    })),
    units: documents.map(({ sourceId, unit = "uv_one" }) => ({
      sourceId,
      unitKind: "file",
      unitVersionId: unit,
    })),
  } as unknown as Scan;
}

/** A concept file that registers the document with this source ID at this path. */
function registration(sourceId: string, path: string): StoredValue<StoredConcept> {
  return {
    file: `.lervo/knowledge/concepts/${sourceId}.yaml`,
    value: { conceptId: documentConceptId(projectId, sourceId), path } as StoredConcept,
  };
}

const conceptsOf = (scan: Scan, stored: StoredValue<StoredConcept>[]) =>
  currentDocumentConcepts({
    searched: scannedSources(scan),
    stored,
    language: "en",
    fallbackTitle: "Document",
  }).concepts;

describe("the concepts a query searches (ADR-0906)", () => {
  it("keeps a registration and derives a concept only for a document without one", () => {
    const stored = [registration("src_a", "docs/a.md")];
    const scan = scanOf([
      { sourceId: "src_a", path: "docs/a.md" },
      { sourceId: "src_b", path: "docs/b.md" },
    ]);
    const concepts = conceptsOf(scan, stored);
    expect(concepts.map(({ value }) => value?.path)).toEqual(["docs/a.md", "docs/b.md"]);
    expect(concepts[0]).toBe(stored[0]);
  });

  it("gives a moved document's identity to its current path when another took the old one", () => {
    const concepts = conceptsOf(
      scanOf([
        { sourceId: "src_moved", path: "docs/new.md" },
        { sourceId: "src_other", path: "docs/old.md" },
      ]),
      [registration("src_moved", "docs/old.md")],
    );
    expect(concepts.map(({ value }) => [value?.conceptId, value?.path])).toEqual([
      [documentConceptId(projectId, "src_moved"), "docs/new.md"],
      [documentConceptId(projectId, "src_other"), "docs/old.md"],
    ]);
  });

  it("names the concept whose registration yielded, and no other", () => {
    const scan = scanOf([
      { sourceId: "src_a", path: "docs/a.md" },
      { sourceId: "src_moved", path: "docs/new.md" },
    ]);
    const stored = [
      registration("src_a", "docs/a.md"),
      registration("src_moved", "docs/old.md"),
      registration("src_gone", "docs/gone.md"),
    ];
    const { yieldedConceptIds } = currentDocumentConcepts({
      ...{ searched: scannedSources(scan), stored, language: "en", fallbackTitle: "Document" },
    });
    expect(yieldedConceptIds).toEqual([documentConceptId(projectId, "src_moved")]);
  });

  it("changes a derived concept's stamp with the unit version the concept cites", () => {
    const at = (unit: string) =>
      conceptsOf(scanOf([{ sourceId: "src_a", path: "docs/a.md", unit }]), [])[0]!;
    expect(at("uv_two").value?.sourceUnitVersionIds).toEqual(["uv_two"]);
    expect(at("uv_two").stamp).not.toBe(at("uv_one").stamp);
    expect(at("uv_one").stamp).toBe(at("uv_one").stamp);
  });
});

describe("the documents a query could not search (ADR-0906)", () => {
  it("names a few of a reason's documents and counts all of them", () => {
    const over = Array.from({ length: 7 }, (_, index) => ({
      sourceId: `src_${index}`,
      path: `docs/${index}.md`,
      more: { contentRetention: "observed_only" as const },
    }));
    const [found, ...others] = reportedUnsearchedDocuments(
      unsearchedDocuments(scanOf(over).sources, new Set()),
    );
    expect(others).toEqual([]);
    expect(found).toMatchObject({ reason: "scan_budget", count: 7 });
    expect(found!.paths).toEqual([0, 1, 2, 3, 4].map((index) => `docs/${index}.md`));
  });

  it("adds what the search corpus had no room for as its own reason", () => {
    const scanned = [{ reason: "unreadable" as const, count: 1, paths: ["docs/x.md"] }];
    expect(withDocumentsLeftOut(scanned, [])).toBe(scanned);
    expect(withDocumentsLeftOut(scanned, ["docs/b.md", "docs/a.md"])).toEqual([
      { reason: "search_corpus_limit", count: 2, paths: ["docs/a.md", "docs/b.md"] },
      ...scanned,
    ]);
  });
});
