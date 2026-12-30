// The concepts structural knowledge registers: one for the index, one for each category's page, and
// one for each document, with the file that holds each and the bound that every reader keeps.
import { stringify } from "yaml";

import { shardedKnowledgeArtifactPath } from "./artifact-paths.js";
import { KNOWLEDGE_CONCEPT_MAXIMUM_BYTES } from "./concept-registry-read.js";
import { documentConceptId } from "./document-concepts.js";
import type { DocumentDerivations } from "./document-derivations.js";
import { sha256, stableId } from "./integrity.js";
import type { RepositoryPublicationLanguage } from "./publication-language.js";
import { scanUnitsBySource } from "./scan-unit-index.js";
import type { DesiredOutput, StructuralDocuments } from "./structural-outputs.js";
import { structuralConceptDirectory } from "./structural-projection.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

interface ConceptSidecar {
  schemaVersion: 1;
  conceptId: string;
  bundleId: string;
  type: "concept" | "decision" | "invariant" | "procedure" | "responsibility";
  publicationProfile: "reference" | "explanation" | "architecture_context";
  publicationLanguage: string;
  title: string;
  path: string;
  ownership: "user" | "lervo_generated";
  publicationStatus: "draft" | "stable" | "deprecated";
  sourceUnitVersionIds: string[];
  assurance: "unreviewed";
  freshness: "current" | "stale";
}

/** The YAML every record of structural knowledge is written in. */
export function structuralRecordYaml(value: unknown): string {
  return stringify(value, { lineWidth: 0, sortMapEntries: true });
}

function conceptType(source: RepositorySource): ConceptSidecar["type"] {
  if (source.kind === "instruction") return "invariant";
  if (source.agentArtifact?.role === "skill" || source.agentArtifact?.role === "legacy_command")
    return "procedure";
  if (source.agentArtifact?.role === "agent_definition") return "responsibility";
  if (/(^|\/)adr\/|(^|\/)decisions?\//i.test(source.path)) return "decision";
  if (/(runbook|how-to|guide|procedure)/i.test(source.path)) return "procedure";
  if (/(ownership|maintainer|codeowners)/i.test(source.path)) return "responsibility";
  return "concept";
}

function profile(source: RepositorySource): ConceptSidecar["publicationProfile"] {
  if (/(architecture|vision)/i.test(source.path)) return "architecture_context";
  if (source.kind === "instruction" || source.agentArtifact !== undefined) return "reference";
  return "explanation";
}

function sourceFileUnit(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  source: RepositorySource,
): RepositorySourceUnitIdentity | undefined {
  return scanUnitsBySource(scan)
    .get(source.sourceId)
    ?.find((item) => item.unitKind === "file");
}

/** Every concept of the scan: the index first, then each category, then each document. */
export function structuralConcepts(input: {
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  bundleId: string;
  language: RepositoryPublicationLanguage;
  index: { title: string; path: string };
  categories: ReadonlyArray<{
    slug: string;
    profile: ConceptSidecar["publicationProfile"];
    title: string;
    path: string;
    sources: readonly RepositorySource[];
  }>;
  documents: readonly RepositorySource[];
  titleOf: StructuralDocuments["titleOf"];
}): ConceptSidecar[] {
  const generatedConceptId = stableId("concept", {
    projectId: input.scan.projectId,
    role: "repository-index",
  });
  const concepts: ConceptSidecar[] = [];
  concepts.push({
    schemaVersion: 1,
    conceptId: generatedConceptId,
    bundleId: input.bundleId,
    type: "concept",
    publicationProfile: "reference",
    publicationLanguage: input.language,
    title: input.index.title,
    path: input.index.path,
    ownership: "lervo_generated",
    publicationStatus: "draft",
    // The index shows counts, totals, category links, and the publication snapshot, not any one
    // file. It cites no file unit: listing every one grew with the repository toward the concept
    // bound, and its freshness is the bundle's snapshot against the current one (query.ts).
    sourceUnitVersionIds: [],
    assurance: "unreviewed",
    freshness: "current",
  });
  for (const category of input.categories) {
    const categoryConceptId = stableId("concept", {
      projectId: input.scan.projectId,
      role: `repository-${category.slug}`,
    });
    concepts.push({
      schemaVersion: 1,
      conceptId: categoryConceptId,
      bundleId: input.bundleId,
      type: "concept",
      publicationProfile: category.profile,
      publicationLanguage: input.language,
      title: category.title,
      path: category.path,
      ownership: "lervo_generated",
      publicationStatus: "draft",
      sourceUnitVersionIds: category.sources
        .map((source) => sourceFileUnit(input.scan, source)?.unitVersionId)
        .filter((item): item is string => item !== undefined),
      assurance: "unreviewed",
      freshness: "current",
    });
  }
  for (const source of input.documents) {
    const sourceUnit = sourceFileUnit(input.scan, source);
    if (sourceUnit === undefined) continue;
    concepts.push({
      schemaVersion: 1,
      conceptId: documentConceptId(input.scan.projectId, source.sourceId),
      bundleId: input.bundleId,
      type: conceptType(source),
      publicationProfile: profile(source),
      publicationLanguage: input.language,
      title: input.titleOf(source),
      path: source.path,
      ownership: "user",
      publicationStatus: "stable",
      sourceUnitVersionIds: [sourceUnit.unitVersionId],
      assurance: "unreviewed",
      freshness: "current",
    });
  }
  return concepts;
}

/**
 * A concept's YAML, refused here when it would pass the concept registry's bound, which every
 * reader of the registry holds. Written, it would block each later plan with a conflict about a
 * file no reader takes; refused here, the compile names the concept and its document instead.
 */
function boundedConceptContent(concept: ConceptSidecar): string {
  const content = structuralRecordYaml(concept);
  const bytes = Buffer.byteLength(content);
  if (bytes > KNOWLEDGE_CONCEPT_MAXIMUM_BYTES)
    throw new RepositoryKnowledgeError(
      "knowledge_source_limit_exceeded",
      `The structural concept ${concept.conceptId} of ${concept.path} would be ${bytes} bytes, past the ${KNOWLEDGE_CONCEPT_MAXIMUM_BYTES}-byte concept registry bound; it was not written.`,
    );
  return content;
}

/** The most bytes one unit takes in a concept's list, and one character of a text in its YAML. */
const LISTED_UNIT_BYTES = 128;
const WRITTEN_CHARACTER_BYTES = 12;
/** Room for every other field of a concept. */
const CONCEPT_FRAME_BYTES = 4_096;

/**
 * Whether every concept is surely within the bound that `boundedConceptContent` holds, told from
 * sizes alone. False says only that one has to be written to know.
 */
export function structuralConceptsSurelyFit(
  input: Pick<StructuralDocuments, "documents" | "titleOf">,
): boolean {
  const room = KNOWLEDGE_CONCEPT_MAXIMUM_BYTES - CONCEPT_FRAME_BYTES;
  return (
    input.documents.length * LISTED_UNIT_BYTES < room &&
    input.documents.every(
      (source) =>
        (source.path.length + input.titleOf(source).length) * WRITTEN_CHARACTER_BYTES < room,
    )
  );
}

/**
 * The file that registers a concept. It is written from the concept alone, so the concept itself
 * is the key it is kept under.
 */
export function conceptOutput(
  concept: ConceptSidecar,
  derivations: DocumentDerivations | undefined,
): DesiredOutput {
  const write = (): DesiredOutput => {
    const content = boundedConceptContent(concept);
    return {
      path: shardedKnowledgeArtifactPath(structuralConceptDirectory, concept.conceptId, "yaml"),
      mediaType: "application/yaml",
      content,
      contentHash: sha256(content),
    };
  };
  return derivations?.derive("concept_file", JSON.stringify(concept), write) ?? write();
}
