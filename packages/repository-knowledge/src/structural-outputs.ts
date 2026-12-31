// What structural knowledge says of a scan: the documents it registers in their groups, the pages
// that list them, and the record that binds them. What happens to the files on disk is decided by
// the plan in `compiler.ts`.
import { posix } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { shardedKnowledgeArtifactPath } from "./artifact-paths.js";
import { conceptOutput, structuralConcepts, structuralRecordYaml } from "./structural-concepts.js";
import { entrypointDispositions, entrypointOutputs } from "./structural-entrypoints.js";
import { sha256, stableId } from "./integrity.js";
import type {
  KnowledgeFileOperation,
  KnowledgeMigrationPlan,
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";
import { documentConceptTitle, isConceptDocument } from "./document-concepts.js";
import type { DocumentDerivations } from "./document-derivations.js";
import { heldTextFactsReader, type DocumentTextFactsReader } from "./document-text-facts.js";
import {
  repositoryPublicationMessages,
  type RepositoryPublicationGroup,
  type RepositoryPublicationLanguage,
  type RepositoryPublicationMessages,
} from "./publication-language.js";
import {
  repositoryKnowledgePublicationSnapshotId,
  repositorySourceCanEnterStructuralPublication,
} from "./publication-snapshot.js";
import { SNAPSHOT_ID_SCHEME } from "./snapshot-groups.js";
import { inArchiveScope } from "./historical-documents.js";
import { type GeneratedOutputRecord } from "./recorded-generations.js";
import { categoryPublications, markdownLink } from "./structural-navigation.js";
import { structuralBundleDirectory } from "./structural-projection.js";
import { structuralPublicationHeader } from "./structural-publication-ownership.js";

/** A file of structural knowledge as a plan would leave it. */
export interface DesiredOutput extends GeneratedOutputRecord {
  mediaType: KnowledgeFileOperation["mediaType"];
  content: string;
}

/** What a plan asks of a document's text: its facts, whether the scan holds the text or not. */
type PublishedDocumentFacts = (
  source: RepositorySource,
) => NonNullable<ReturnType<DocumentTextFactsReader>>;

function publishedDocumentFacts(factsOf: DocumentTextFactsReader): PublishedDocumentFacts {
  return (source) => {
    const facts = factsOf(source);
    if (facts === null)
      throw new TypeError(`The scan left ${source.path} unread, and its facts were not given.`);
    return facts;
  };
}

function groupKey(
  source: RepositorySource,
  archiveScopePaths: readonly string[],
  factsOf: PublishedDocumentFacts,
): RepositoryPublicationGroup | null {
  if (
    source.kind === "documentation" &&
    (inArchiveScope(source.path, archiveScopePaths) || factsOf(source).historicalMarker !== null)
  )
    return "historical";
  if (source.agentArtifact?.role === "behavioral_instruction" || source.kind === "instruction")
    return "agent_instructions";
  if (source.agentArtifact?.role === "skill" || source.agentArtifact?.role === "legacy_command")
    return "agent_workflows";
  if (source.agentArtifact?.role === "agent_definition") return "agent_definitions";
  if (source.kind === "documentation") {
    if (/(architecture|vision)/i.test(source.path)) return "architecture";
    if (/(^|\/)adr\//i.test(source.path)) return "decisions";
    if (/(^|\/)(specs?|reference)\//i.test(source.path)) return "specifications";
    return "documentation";
  }
  return null;
}

interface StructuralPublication {
  language: RepositoryPublicationLanguage;
  maxNavigationEntries: number;
  maxNavigationBytes: number;
}

export interface StructuralDocuments {
  documents: RepositorySource[];
  groups: Map<RepositoryPublicationGroup, RepositorySource[]>;
  titleOf: (source: RepositorySource) => string;
}

const groupDefinitions = [
  { key: "agent_instructions", slug: "instructions", profile: "reference" as const },
  { key: "agent_workflows", slug: "agent-workflows", profile: "reference" as const },
  { key: "agent_definitions", slug: "agent-definitions", profile: "reference" as const },
  { key: "architecture", slug: "architecture", profile: "architecture_context" as const },
  { key: "specifications", slug: "specifications", profile: "reference" as const },
  { key: "decisions", slug: "decisions", profile: "reference" as const },
  { key: "documentation", slug: "documentation", profile: "explanation" as const },
  { key: "historical", slug: "historical", profile: "explanation" as const },
] as const;

/** The documents structural knowledge registers, in their groups, and the title of each. */
export function structuralDocuments(input: {
  sources: readonly RepositorySource[];
  language: RepositoryPublicationLanguage;
  archiveScopes: readonly string[];
  documentFacts: DocumentTextFactsReader | undefined;
}): StructuralDocuments {
  const documents = input.sources.filter(
    (source) =>
      isConceptDocument(source) &&
      source.status === "included" &&
      (source.content !== undefined || source.contentRetention === "deferred"),
  );
  const factsOf = publishedDocumentFacts(input.documentFacts ?? heldTextFactsReader());
  const { sourceTitleFallback } = repositoryPublicationMessages(input.language);
  /** A document's title stands in its concept and on a page, so it is made once. */
  const titles = new Map<RepositorySource, string>();
  return {
    documents,
    groups: documentGroups(documents, input.archiveScopes, factsOf),
    titleOf: (source) => {
      const title =
        titles.get(source) ??
        documentConceptTitle(
          { path: source.path, firstHeading: factsOf(source).firstHeading },
          input.language,
          sourceTitleFallback,
        );
      titles.set(source, title);
      return title;
    },
  };
}

function documentGroups(
  documents: RepositorySource[],
  archiveScopePaths: readonly string[],
  factsOf: PublishedDocumentFacts,
): Map<RepositoryPublicationGroup, RepositorySource[]> {
  const groups = new Map<RepositoryPublicationGroup, RepositorySource[]>();
  for (const source of documents) {
    const key = groupKey(source, archiveScopePaths, factsOf);
    if (key === null) continue;
    const values = groups.get(key) ?? [];
    values.push(source);
    groups.set(key, values);
  }
  return groups;
}

function structuralOverview(input: {
  indexPath: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  groups: Map<RepositoryPublicationGroup, RepositorySource[]>;
  messages: RepositoryPublicationMessages;
}): string {
  const counts = new Map<string, number>();
  const eligibleSources = input.scan.sources.filter(repositorySourceCanEnterStructuralPublication);
  const publicationSources = eligibleSources.filter((item) => item.status === "included");
  for (const source of publicationSources) {
    counts.set(source.kind, (counts.get(source.kind) ?? 0) + 1);
  }
  const lines = [
    structuralPublicationHeader,
    `# ${input.messages.repositoryKnowledge}`,
    "",
    `> ${input.messages.generatedOverview}`,
    "",
    `## ${input.messages.inventory}`,
    "",
    input.messages.publicationSnapshot({
      snapshotId: repositoryKnowledgePublicationSnapshotId(input.scan),
      included: publicationSources.length,
      includedBytes: publicationSources.reduce((total, source) => total + source.byteCount, 0),
      excluded: eligibleSources.filter((item) => item.status === "excluded").length,
      unsupported: eligibleSources.filter((item) => item.status === "unsupported").length,
    }),
    "",
    ...[...counts.entries()]
      .sort(([left], [right]) => inOneOrder(left, right))
      .map(([kind, count]) => `- ${kind}: ${count}`),
  ];
  lines.push("", `## ${input.messages.knowledgeMap}`, "");
  for (const definition of groupDefinitions) {
    const sources = input.groups.get(definition.key);
    if (sources === undefined || sources.length === 0) continue;
    const categoryPath = `${input.indexPath.slice(0, input.indexPath.lastIndexOf("/") + 1)}${definition.slug}.md`;
    lines.push(
      `- [${input.messages.groups[definition.key]}](${markdownLink(input.indexPath, categoryPath)}) — ${input.messages.itemCount(sources.length, "concept")}`,
    );
  }
  if ([...input.groups.values()].every((items) => items.length === 0)) {
    lines.push("", `## ${input.messages.startingPoint}`, "", input.messages.noPublications);
  }
  lines.push(
    "",
    `## ${input.messages.evidenceSemantics}`,
    "",
    input.messages.evidenceExplanation,
    "",
  );
  return lines.join("\n");
}

/** The stored record of the structural bundle, with the scheme its snapshot id was made by. */
function structuralBundleContent(bundle: {
  bundleId: string;
  title: string;
  publicationLanguage: string;
  entryPath: string;
  publicationRoot: string;
  conceptIds: readonly string[];
  sourceSnapshotId: string;
}): string {
  return structuralRecordYaml({
    schemaVersion: 1,
    ...bundle,
    sourceSnapshotScheme: SNAPSHOT_ID_SCHEME,
    assurance: "unreviewed",
  });
}

/** The pages that list each group's documents. */
export function structuralCategoryPages(input: {
  publicationRoot: string;
  publication: StructuralPublication;
  groups: StructuralDocuments["groups"];
  titleOf: StructuralDocuments["titleOf"];
}): Array<Omit<DesiredOutput, "contentHash">> {
  const messages = repositoryPublicationMessages(input.publication.language);
  return groupDefinitions.flatMap(({ key, slug }) => {
    const sources = input.groups.get(key) ?? [];
    return sources.length === 0
      ? []
      : categoryPublications({
          label: messages.groups[key],
          slug,
          path: posix.join(input.publicationRoot, `${slug}.md`),
          sources,
          messages,
          maxEntries: input.publication.maxNavigationEntries,
          maxBytes: input.publication.maxNavigationBytes,
          titleOf: input.titleOf,
          historical: key === "historical",
        });
  });
}

/** Every file of structural knowledge that follows from the scan, apart from the state of a run. */
export function desiredOutputs(input: {
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  projectName: string;
  generatedPaths: ReadonlySet<string>;
  publicationRoot: string;
  publication: StructuralPublication;
  archiveScopes: readonly string[];
  /** The policy hands the repository's knowledge to the Lervo store. */
  rulesInStore: boolean;
  derivations: DocumentDerivations | undefined;
  documentFacts: DocumentTextFactsReader | undefined;
}): {
  outputs: DesiredOutput[];
  registeredUserDocuments: number;
  generatedConcepts: number;
  entrypoints: KnowledgeMigrationPlan["entrypoints"];
} {
  const messages = repositoryPublicationMessages(input.publication.language);
  const entrypoints = entrypointDispositions(input);
  const { documents, groups, titleOf } = structuralDocuments({
    sources: input.scan.sources,
    language: input.publication.language,
    archiveScopes: input.archiveScopes,
    documentFacts: input.documentFacts,
  });
  const publicationSnapshotId = repositoryKnowledgePublicationSnapshotId(input.scan);
  const bundleId = stableId("bundle", {
    projectId: input.scan.projectId,
    purpose: "repository-knowledge",
  });
  const indexPath = posix.join(input.publicationRoot, "index.md");
  const concepts = structuralConcepts({
    scan: input.scan,
    bundleId,
    language: input.publication.language,
    index: { title: messages.repositoryKnowledge, path: indexPath },
    categories: groupDefinitions.flatMap(({ key, slug, profile }) => {
      const sources = groups.get(key) ?? [];
      const path = posix.join(input.publicationRoot, `${slug}.md`);
      return sources.length === 0
        ? []
        : [{ slug, profile, title: messages.groups[key], path, sources }];
    }),
    documents,
    titleOf,
  });

  const base: Array<Omit<DesiredOutput, "contentHash">> = [
    ...entrypointOutputs({ ...input, entrypoints, messages, indexPath }),
    {
      path: indexPath,
      mediaType: "text/markdown",
      content: structuralOverview({ indexPath, scan: input.scan, groups, messages }),
    },
    ...structuralCategoryPages({ ...input, groups, titleOf }),
    {
      path: shardedKnowledgeArtifactPath(structuralBundleDirectory, bundleId, "yaml"),
      mediaType: "application/yaml",
      content: structuralBundleContent({
        bundleId,
        title: messages.repositoryKnowledge,
        publicationLanguage: input.publication.language,
        entryPath: indexPath,
        publicationRoot: input.publicationRoot,
        conceptIds: concepts.map((concept) => concept.conceptId),
        sourceSnapshotId: publicationSnapshotId,
      }),
    },
  ];
  const outputs = [
    ...base.map((output) => ({ ...output, contentHash: sha256(output.content) })),
    ...concepts.map((concept) => conceptOutput(concept, input.derivations)),
  ];
  return {
    outputs,
    registeredUserDocuments: documents.length,
    generatedConcepts: concepts.filter(({ ownership }) => ownership === "lervo_generated").length,
    entrypoints,
  };
}
