import { assertCompleteRepositoryKnowledgeScan } from "./scan-coverage.js";
import { lstat, readFile } from "node:fs/promises";
import { posix, relative, resolve, sep } from "node:path";

import { loadProjectManifest } from "@lervo/project";
import { stringify } from "yaml";

import { shardedKnowledgeArtifactPath } from "./artifact-paths.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import {
  currentKnowledgeProjectionOutputs,
  legacyKnowledgeProjectionDeleteOperations,
} from "./state-projections.js";
import type {
  KnowledgeFileOperation,
  KnowledgeMigrationPlan,
  RepositoryKnowledgeScan,
  RepositoryKnowledgeScanOptions,
  RepositoryKnowledgePreparedScanOptions,
  RepositorySource,
  RepositorySourceUnit,
  RepositorySourceUnitIdentity,
  RepositoryEntrypointDisposition,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";
import { documentConceptId, documentConceptTitle, isConceptDocument } from "./document-concepts.js";
import type { DocumentDerivations } from "./document-derivations.js";
import { heldTextFactsReader, type DocumentTextFactsReader } from "./document-text-facts.js";
import { KNOWLEDGE_CONCEPT_MAXIMUM_BYTES } from "./concept-registry-read.js";
import {
  assertNoKnowledgeMaterializationTransaction,
  type EnclosingKnowledgeTransaction,
} from "./materialization-owner.js";
import { summarizeRepositoryAgentArtifacts } from "./agent-artifact-summary.js";
import {
  repositoryPublicationMessages,
  type RepositoryPublicationGroup,
  type RepositoryPublicationMessages,
} from "./publication-language.js";
import {
  repositoryKnowledgePublicationSnapshotId,
  repositorySourceCanEnterStructuralPublication,
} from "./publication-snapshot.js";
import { SNAPSHOT_ID_SCHEME } from "./snapshot-groups.js";
import { repositoryInstructionPaths } from "./document-layout.js";
import { archiveScopes, inArchiveScope } from "./historical-documents.js";
import { repositoryInstructionRouteBlock } from "./instruction-routes.js";
import { summarizeIncrementalReconciliation } from "./incremental-reconciliation.js";
import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import { publicationIgnoreOutput } from "./projection-ignore.js";
import {
  recordedGenerations,
  type GeneratedOutputRecord,
  type GenerationManifest,
} from "./recorded-generations.js";
import { categoryPublications, markdownLink } from "./structural-navigation.js";
import { scanUnitsBySource } from "./scan-unit-index.js";
import { scanWithoutEvidence } from "./scan-without-evidence.js";
import {
  isRebuildableStructuralProjectionPath,
  structuralBundleDirectory,
  structuralConceptDirectory,
  structuralManifestPath,
  structuralProjectionLayoutVersion,
} from "./structural-projection.js";
import {
  isRegeneratableStructuralPublication,
  structuralPublicationHeader,
} from "./structural-publication-ownership.js";

interface DesiredOutput extends GeneratedOutputRecord {
  mediaType: KnowledgeFileOperation["mediaType"];
  content: string;
}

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

function yaml(value: unknown): string {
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
      .sort(([left], [right]) => left.localeCompare(right))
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

function sourceFileUnit(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  source: RepositorySource,
): RepositorySourceUnitIdentity | undefined {
  return scanUnitsBySource(scan)
    .get(source.sourceId)
    ?.find((item) => item.unitKind === "file");
}

/** The AGENTS.md route block for the scanned instructions and skills. */
function instructionRouteBlockOf(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  rulesInStore: boolean,
): string {
  return repositoryInstructionRouteBlock({
    rulesInStore,
    instructions: scan.sources.flatMap((source) =>
      source.status === "included" &&
      source.content !== undefined &&
      source.path.startsWith("docs/instructions/") &&
      source.path.endsWith(".md")
        ? [{ path: source.path, instructionPaths: repositoryInstructionPaths(source.content) }]
        : [],
    ),
    skills: scan.sources.flatMap((source) =>
      source.status === "included" &&
      source.path.startsWith(".agents/skills/") &&
      source.path.endsWith("/SKILL.md")
        ? [{ path: source.path }]
        : [],
    ),
  });
}

/**
 * A concept's YAML, refused here when it would pass the concept registry's bound, which every
 * reader of the registry holds. Written, it would block each later plan with a conflict about a
 * file no reader takes; refused here, the compile names the concept and its document instead.
 */
function boundedConceptContent(concept: ConceptSidecar): string {
  const content = yaml(concept);
  const bytes = Buffer.byteLength(content);
  if (bytes > KNOWLEDGE_CONCEPT_MAXIMUM_BYTES)
    throw new RepositoryKnowledgeError(
      "knowledge_source_limit_exceeded",
      `The structural concept ${concept.conceptId} of ${concept.path} would be ${bytes} bytes, past the ${KNOWLEDGE_CONCEPT_MAXIMUM_BYTES}-byte concept registry bound; it was not written.`,
    );
  return content;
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
  return yaml({
    schemaVersion: 1,
    ...bundle,
    sourceSnapshotScheme: SNAPSHOT_ID_SCHEME,
    assurance: "unreviewed",
  });
}

/**
 * The file that registers a concept. It is written from the concept alone, so the concept itself
 * is the key it is kept under.
 */
function conceptOutput(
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

/** What the plan does with each entrypoint: a user's own stays, an absent one can be generated. */
function entrypointDispositions(input: {
  scan: Pick<RepositoryKnowledgeScan<RepositorySourceUnitIdentity>, "sources">;
  generatedPaths: ReadonlySet<string>;
}): KnowledgeMigrationPlan["entrypoints"] {
  const sourcePaths = new Set(input.scan.sources.map((source) => source.path));
  const disposition = (
    path: RepositoryEntrypointDisposition["path"],
    audience: RepositoryEntrypointDisposition["audience"],
    missingAction: RepositoryEntrypointDisposition["action"],
  ): RepositoryEntrypointDisposition =>
    sourcePaths.has(path)
      ? {
          path,
          audience,
          status: "present",
          action: "preserve_user",
          reason: "Existing user-owned bytes are never rewritten by structural migration.",
        }
      : input.generatedPaths.has(path)
        ? {
            path,
            audience,
            status: "present_generated",
            action: missingAction,
            reason:
              "The current bytes are a recorded Lervo generation and may be refreshed deterministically.",
          }
        : {
            path,
            audience,
            status: "missing",
            action: missingAction,
            reason:
              missingAction === "provider_bridge_required"
                ? "Provider entrypoints are created only through an explicit, profiled bridge plan."
                : "The canonical entrypoint is absent, so migration can create a bounded generated starting point.",
          };
  return {
    readme: disposition("README.md", "human", "create_generated"),
    agents: disposition("AGENTS.md", "agent", "create_generated"),
    claude: disposition("CLAUDE.md", "provider_agent", "provider_bridge_required"),
  };
}

function desiredOutputs(input: {
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  projectName: string;
  generatedPaths: ReadonlySet<string>;
  publicationRoot: string;
  publication: {
    language: import("./publication-language.js").RepositoryPublicationLanguage;
    maxNavigationEntries: number;
    maxNavigationBytes: number;
  };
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
  const documents = input.scan.sources.filter(
    (source) =>
      source.status === "included" &&
      (source.content !== undefined || source.contentRetention === "deferred") &&
      isConceptDocument(source),
  );
  const factsOf = publishedDocumentFacts(input.documentFacts ?? heldTextFactsReader());
  const titleOf = (source: RepositorySource): string =>
    documentConceptTitle(
      { path: source.path, firstHeading: factsOf(source).firstHeading },
      input.publication.language,
      messages.sourceTitleFallback,
    );
  const instructionRouteBlock = instructionRouteBlockOf(input.scan, input.rulesInStore);
  const publicationSnapshotId = repositoryKnowledgePublicationSnapshotId(input.scan);
  const bundleId = stableId("bundle", {
    projectId: input.scan.projectId,
    purpose: "repository-knowledge",
  });
  const indexPath = posix.join(input.publicationRoot, "index.md");
  const groups = documentGroups(documents, input.archiveScopes, factsOf);
  const generatedConceptId = stableId("concept", {
    projectId: input.scan.projectId,
    role: "repository-index",
  });
  const concepts: ConceptSidecar[] = [];
  concepts.push({
    schemaVersion: 1,
    conceptId: generatedConceptId,
    bundleId,
    type: "concept",
    publicationProfile: "reference",
    publicationLanguage: input.publication.language,
    title: messages.repositoryKnowledge,
    path: indexPath,
    ownership: "lervo_generated",
    publicationStatus: "draft",
    // The index shows counts, totals, category links, and the publication snapshot, not any one
    // file. It cites no file unit: listing every one grew with the repository toward the concept
    // bound, and its freshness is the bundle's snapshot against the current one (query.ts).
    sourceUnitVersionIds: [],
    assurance: "unreviewed",
    freshness: "current",
  });
  const categoryOutputs: Array<Omit<DesiredOutput, "contentHash">> = [];
  let activeCategoryCount = 0;
  for (const definition of groupDefinitions) {
    const sources = groups.get(definition.key) ?? [];
    const categoryPath = posix.join(input.publicationRoot, `${definition.slug}.md`);
    if (sources.length === 0) continue;
    activeCategoryCount += 1;
    const label = messages.groups[definition.key];
    const categoryConceptId = stableId("concept", {
      projectId: input.scan.projectId,
      role: `repository-${definition.slug}`,
    });
    concepts.push({
      schemaVersion: 1,
      conceptId: categoryConceptId,
      bundleId,
      type: "concept",
      publicationProfile: definition.profile,
      publicationLanguage: input.publication.language,
      title: label,
      path: categoryPath,
      ownership: "lervo_generated",
      publicationStatus: "draft",
      sourceUnitVersionIds: sources
        .map((source) => sourceFileUnit(input.scan, source)?.unitVersionId)
        .filter((item): item is string => item !== undefined),
      assurance: "unreviewed",
      freshness: "current",
    });
    categoryOutputs.push(
      ...categoryPublications({
        label,
        slug: definition.slug,
        path: categoryPath,
        sources,
        messages,
        maxEntries: input.publication.maxNavigationEntries,
        maxBytes: input.publication.maxNavigationBytes,
        titleOf,
        historical: definition.key === "historical",
      }),
    );
  }
  for (const source of documents) {
    const sourceUnit = sourceFileUnit(input.scan, source);
    if (sourceUnit === undefined) continue;
    concepts.push({
      schemaVersion: 1,
      conceptId: documentConceptId(input.scan.projectId, source.sourceId),
      bundleId,
      type: conceptType(source),
      publicationProfile: profile(source),
      publicationLanguage: input.publication.language,
      title: titleOf(source),
      path: source.path,
      ownership: "user",
      publicationStatus: "stable",
      sourceUnitVersionIds: [sourceUnit.unitVersionId],
      assurance: "unreviewed",
      freshness: "current",
    });
  }

  const base: Array<Omit<DesiredOutput, "contentHash">> = [
    ...(entrypoints.readme.action === "create_generated"
      ? [
          {
            path: "README.md",
            mediaType: "text/markdown" as const,
            content: [
              "<!-- lervo:generated repository-entrypoint-v1 -->",
              `# ${input.projectName}`,
              "",
              messages.generatedReadmeSummary,
              "",
              `## ${messages.readmeStartHeading}`,
              "",
              `- ${messages.repositoryKnowledgeEntry(indexPath)}`,
              ...messages.readmeRules.map((rule) => `- ${rule}`),
              "",
            ].join("\n"),
          },
        ]
      : []),
    ...(entrypoints.agents.action === "create_generated"
      ? [
          {
            path: "AGENTS.md",
            mediaType: "text/markdown" as const,
            content: [
              "<!-- lervo:generated repository-agent-entrypoint-v1 -->",
              `# ${messages.agentsTitle}`,
              "",
              messages.generatedAgentsPurpose,
              "",
              `- ${messages.agentKnowledgeEntry(indexPath)}`,
              ...messages.agentRules.map((rule) => `- ${rule}`),
              "",
              instructionRouteBlock.trimEnd(),
              "",
            ].join("\n"),
          },
        ]
      : []),
    {
      path: indexPath,
      mediaType: "text/markdown",
      content: structuralOverview({ indexPath, scan: input.scan, groups, messages }),
    },
    ...categoryOutputs,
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
    generatedConcepts: 1 + activeCategoryCount,
    entrypoints,
  };
}

async function inspectOperation(input: {
  root: string;
  output: DesiredOutput;
  previousHashes: Map<string, Set<string>>;
  repairMode: KnowledgeMigrationPlan["repairMode"];
  publicationRoot: string;
}): Promise<KnowledgeFileOperation> {
  const desired = {
    path: input.output.path,
    mediaType: input.output.mediaType,
    content: input.output.content,
    desiredHash: input.output.contentHash,
  };
  const absolute = resolve(input.root, input.output.path);
  const fromRoot = relative(input.root, absolute);
  if (fromRoot.startsWith(`..${sep}`) || fromRoot === "..") {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `Output path escapes the repository: ${input.output.path}`,
    );
  }
  try {
    const stats = await lstat(absolute);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      return {
        ...desired,
        action: "conflict",
        ownership: "lervo_generated",
        reason: "target_is_not_regular_file",
      };
    }
    const current = await readFile(absolute);
    const currentHash = sha256(current);
    if (currentHash === input.output.contentHash) {
      return {
        ...desired,
        action: "unchanged",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
      };
    }
    if (
      input.previousHashes.get(input.output.path)?.has(currentHash) === true ||
      isRebuildableStructuralProjectionPath(input.output.path) ||
      input.output.path.startsWith(".lervo/state/knowledge/")
    ) {
      return {
        ...desired,
        action: "update",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
        replacesLervoBytes: true,
      };
    }
    if (
      isRegeneratableStructuralPublication({
        path: input.output.path,
        publicationRoot: input.publicationRoot,
        currentContent: current,
        desiredContent: input.output.content,
      })
    ) {
      return {
        ...desired,
        action: "update",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
        reason: "regenerate_edited_generated_publication",
      };
    }
    if (
      input.repairMode === "replace_unrecorded_structural_records" &&
      /^\.lervo\/knowledge\/(?:bundles|concepts)\/[a-f0-9]{2}\/(?:bundle|concept)_[a-f0-9]{24}\.yaml$/u.test(
        input.output.path,
      )
    ) {
      return {
        ...desired,
        action: "update",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
        reason: "repair_unrecorded_structural_record",
      };
    }
    return {
      ...desired,
      action: "conflict",
      ownership: "lervo_generated",
      expectedCurrentHash: currentHash,
      reason: "existing_bytes_are_not_a_recorded_lervo_generation",
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...desired, action: "create", ownership: "lervo_generated" };
    }
    throw error;
  }
}

async function inspectDeleteOperation(input: {
  root: string;
  path: string;
  previousHashes: Map<string, Set<string>>;
}): Promise<KnowledgeFileOperation | null> {
  const absolute = resolve(input.root, input.path);
  const fromRoot = relative(input.root, absolute);
  if (fromRoot.startsWith(`..${sep}`) || fromRoot === "..") {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `Delete path escapes the repository: ${input.path}`,
    );
  }
  try {
    const stats = await lstat(absolute);
    if (!stats.isFile() || stats.isSymbolicLink()) return null;
    const currentHash = sha256(await readFile(absolute));
    if (input.previousHashes.get(input.path)?.has(currentHash) !== true) return null;
    return {
      path: input.path,
      action: "delete",
      ownership: "lervo_generated",
      mediaType: input.path.endsWith(".md")
        ? "text/markdown"
        : input.path.endsWith(".yaml")
          ? "application/yaml"
          : input.path.endsWith("/.gitignore")
            ? "text/plain"
            : "application/json",
      expectedCurrentHash: currentHash,
      desiredHash: sha256("lervo:absent\n"),
      replacesLervoBytes: true,
      reason: "no_longer_generated",
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function createKnowledgeMigrationPlan(input: {
  repositoryRoot: string;
  mode?: "migrate" | "refresh";
  repairMode?: KnowledgeMigrationPlan["repairMode"];
  reconciliationMode?: KnowledgeMigrationPlan["reconciliation"]["strategy"];
  supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
  preparedScan?: RepositoryKnowledgePreparedScanOptions<RepositorySourceUnitIdentity>["preparedScan"];
  derivations?: DocumentDerivations | undefined;
  /** The facts of a prepared scan's documents; needed where the scan left their text unread. */
  documentFacts?: DocumentTextFactsReader | undefined;
}): Promise<KnowledgeMigrationPlan> {
  const root = resolve(input.repositoryRoot);
  const { manifest, policy, scan, previous } = await configuredRepositoryKnowledgeScan(root, {
    ...(input.supplementalSources === undefined
      ? {}
      : { supplementalSources: input.supplementalSources }),
    ...(input.preparedScan === undefined ? {} : { preparedScan: input.preparedScan }),
  });
  return buildKnowledgeMigrationPlan({
    root,
    manifest,
    policy,
    scan,
    previous,
    mode: input.mode ?? "migrate",
    repairMode: input.repairMode ?? "none",
    reconciliationMode: input.reconciliationMode ?? "full",
    derivations: input.derivations,
    documentFacts: input.documentFacts,
  });
}

/** Deletes the generated files and manifests of an earlier plan that this one no longer writes. */
async function staleGeneratedOperations(
  root: string,
  previous: Awaited<ReturnType<typeof recordedGenerations>>,
  desiredPaths: ReadonlySet<string>,
): Promise<KnowledgeFileOperation[]> {
  const stale = [
    ...[...previous.structuralPaths].filter((path) => !desiredPaths.has(path)),
    ...[...previous.structuralManifestPaths].filter((path) => path !== structuralManifestPath),
  ];
  const operations = await Promise.all(
    stale.map((path) => inspectDeleteOperation({ root, path, previousHashes: previous.hashes })),
  );
  return operations.filter((operation) => operation !== null);
}

async function buildKnowledgeMigrationPlan(input: {
  root: string;
  manifest: Awaited<ReturnType<typeof loadProjectManifest>>;
  policy: Awaited<ReturnType<typeof loadRepositoryKnowledgePolicy>>;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  previous: Awaited<ReturnType<typeof recordedGenerations>>;
  mode: "migrate" | "refresh";
  repairMode: KnowledgeMigrationPlan["repairMode"];
  reconciliationMode: KnowledgeMigrationPlan["reconciliation"]["strategy"];
  /** ADR-0713: held registry files this plan neither reads, writes, deletes, nor re-records. */
  heldOutputPaths?: ReadonlySet<string>;
  derivations: DocumentDerivations | undefined;
  documentFacts: DocumentTextFactsReader | undefined;
}): Promise<KnowledgeMigrationPlan> {
  const { root, manifest, policy, previous } = input;
  const scan = scanWithoutEvidence(input.scan);
  const held = input.heldOutputPaths ?? new Set<string>();
  assertCompleteRepositoryKnowledgeScan(root, scan);
  const layout = await loadDocumentLayoutContract(root);
  const compilation = desiredOutputs({
    scan,
    projectName: manifest.name,
    generatedPaths: previous.structuralPaths,
    publicationRoot: policy.publicationRoot,
    publication: policy.publication,
    archiveScopes: archiveScopes(layout.taxonomy),
    rulesInStore: policy.knowledge?.authority === "store",
    derivations: input.derivations,
    documentFacts: input.documentFacts,
  });
  const impact = await analyzeRepositoryKnowledgeImpact({ repositoryRoot: root, scan });
  const reconciliation = await summarizeIncrementalReconciliation({
    repositoryRoot: root,
    scan,
    strategy: input.reconciliationMode,
  });
  const publicationIgnore = await publicationIgnoreOutput({
    root,
    publicationRoot: policy.publicationRoot,
    outputPaths: compilation.outputs.map((output) => output.path),
  });
  const structuralOutputs: DesiredOutput[] = [
    ...compilation.outputs,
    ...(publicationIgnore === null
      ? []
      : [{ ...publicationIgnore, contentHash: sha256(publicationIgnore.content) }]),
    ...currentKnowledgeProjectionOutputs(scan, impact),
  ].filter((output) => !held.has(output.path));
  // A held output keeps the hash the current manifest records for it: Lervo wrote nothing new.
  const generationOutputs: Array<Pick<DesiredOutput, "path" | "contentHash">> = [
    ...structuralOutputs,
    ...[...held].flatMap((path) => {
      const contentHash = previous.currentStructuralOutputs.get(path);
      return contentHash === undefined ? [] : [{ path, contentHash }];
    }),
  ].sort((left, right) => left.path.localeCompare(right.path));
  const publicationSnapshotId = repositoryKnowledgePublicationSnapshotId(scan);
  const generationId = stableId("gen", {
    projectId: manifest.projectId,
    sourceSnapshotId: publicationSnapshotId,
    outputs: generationOutputs.map(({ path, contentHash }) => ({ path, contentHash })),
    compiler: "lervo.structural@2",
  });
  const generationManifest: GenerationManifest = {
    schemaVersion: structuralProjectionLayoutVersion,
    generationId,
    projectId: manifest.projectId,
    sourceSnapshotId: publicationSnapshotId,
    compiler: { id: "lervo.structural", version: "2", capability: "bounded_read_only_no_tools" },
    outputs: generationOutputs.map(({ path, contentHash }) => ({ path, contentHash })),
  };
  const manifestContent = `${JSON.stringify(generationManifest, null, 2)}\n`;
  const allOutputs: DesiredOutput[] = [
    ...structuralOutputs,
    {
      path: structuralManifestPath,
      mediaType: "application/json",
      content: manifestContent,
      contentHash: sha256(manifestContent),
    },
  ];
  const desiredPaths = new Set([...generationOutputs.map((output) => output.path), ...held]);
  const staleOperations = await staleGeneratedOperations(root, previous, desiredPaths);
  const derivedStateOperations = await legacyKnowledgeProjectionDeleteOperations(root);
  const blockers = layout.blockers;
  const operations = [
    ...(await Promise.all(
      allOutputs.map((output) =>
        inspectOperation({
          root,
          output,
          previousHashes: previous.hashes,
          repairMode: input.repairMode,
          publicationRoot: policy.publicationRoot,
        }),
      ),
    )),
    ...staleOperations,
    ...derivedStateOperations,
  ];
  operations.sort((left, right) => left.path.localeCompare(right.path));
  const planMaterials = {
    projectId: manifest.projectId,
    sourceSnapshotId: scan.snapshotId,
    policyHash: sha256(canonicalJson(policy)),
    compiler: "lervo.structural@2",
    repairMode: input.repairMode,
    reconciliation,
    operations: operations.map((operation) =>
      operation.action === "delete"
        ? operation
        : (({ content: _content, ...value }) => value)(operation),
    ),
    blockers,
  };
  return {
    schemaVersion: 1,
    planId: stableId("kplan", planMaterials),
    projectId: manifest.projectId,
    repositoryRoot: root,
    status:
      blockers.length > 0 || operations.some((operation) => operation.action === "conflict")
        ? "blocked"
        : "ready",
    mode: input.mode,
    repairMode: input.repairMode,
    reconciliation,
    sourceSnapshotId: scan.snapshotId,
    policyHash: planMaterials.policyHash,
    compiler: { id: "lervo.structural", version: "2", capability: "bounded_read_only_no_tools" },
    coverage: scan.inventoryCoverage,
    impact: impact.summary,
    impactReportId: impact.reportId,
    operations,
    blockers,
    registeredUserDocuments: compilation.registeredUserDocuments,
    generatedConcepts: compilation.generatedConcepts,
    entrypoints: compilation.entrypoints,
    agentArtifacts: summarizeRepositoryAgentArtifacts(scan),
  };
}

export async function createKnowledgeMigrationPlanForScan(input: {
  repositoryRoot: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  mode?: "migrate" | "refresh";
  /** ADR-0713: held concept files the recompile leaves untouched and its manifest re-records. */
  heldOutputPaths?: ReadonlySet<string>;
  derivations?: DocumentDerivations | undefined;
  documentFacts?: DocumentTextFactsReader | undefined;
}): Promise<KnowledgeMigrationPlan> {
  const root = resolve(input.repositoryRoot);
  await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
  const [manifest, policy, previous] = await Promise.all([
    loadProjectManifest(root),
    loadRepositoryKnowledgePolicy(root),
    recordedGenerations(root),
  ]);
  if (manifest.projectId !== input.scan.projectId || policy.policyId !== input.scan.policyId) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The virtual knowledge scan project or policy differs from the current repository.",
    );
  }
  return buildKnowledgeMigrationPlan({
    root,
    manifest,
    policy,
    scan: input.scan,
    previous,
    mode: input.mode ?? "refresh",
    repairMode: "none",
    reconciliationMode: "full",
    derivations: input.derivations,
    documentFacts: input.documentFacts,
    ...(input.heldOutputPaths === undefined ? {} : { heldOutputPaths: input.heldOutputPaths }),
  });
}

async function configuredRepositoryKnowledgeScan<
  Unit extends RepositorySourceUnitIdentity = RepositorySourceUnit,
>(
  repositoryRoot: string,
  options: RepositoryKnowledgeScanOptions &
    RepositoryKnowledgePreparedScanOptions<Unit> & {
      allowTransactionPlanId?: string | EnclosingKnowledgeTransaction;
    } = {},
): Promise<{
  manifest: Awaited<ReturnType<typeof loadProjectManifest>>;
  policy: Awaited<ReturnType<typeof loadRepositoryKnowledgePolicy>>;
  scan: RepositoryKnowledgeScan<Unit | RepositorySourceUnit>;
  previous: Awaited<ReturnType<typeof recordedGenerations>>;
}> {
  const root = resolve(repositoryRoot);
  await assertNoKnowledgeMaterializationTransaction({
    repositoryRoot: root,
    ...(options.allowTransactionPlanId === undefined
      ? {}
      : { allowedPlanId: options.allowTransactionPlanId }),
  });
  const manifest = await loadProjectManifest(root);
  const policy = await loadRepositoryKnowledgePolicy(root);
  const previous = await recordedGenerations(root);
  const scan =
    options.preparedScan ??
    (await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: manifest.projectId,
      policy,
      generatedPaths: previous.paths,
      ...(options.supplementalSources === undefined
        ? {}
        : { supplementalSources: options.supplementalSources }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }));
  if (scan.projectId !== manifest.projectId || scan.policyId !== policy.policyId) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The prepared knowledge scan project or policy differs from the current repository.",
    );
  }
  return { manifest, policy, scan, previous };
}

export async function scanConfiguredRepositoryKnowledge<
  Unit extends RepositorySourceUnitIdentity = RepositorySourceUnit,
>(
  repositoryRoot: string,
  options: RepositoryKnowledgeScanOptions &
    RepositoryKnowledgePreparedScanOptions<Unit> & {
      allowTransactionPlanId?: string | EnclosingKnowledgeTransaction;
    } = {},
): Promise<{
  manifest: Awaited<ReturnType<typeof loadProjectManifest>>;
  policy: Awaited<ReturnType<typeof loadRepositoryKnowledgePolicy>>;
  scan: RepositoryKnowledgeScan<Unit | RepositorySourceUnit>;
}> {
  const { manifest, policy, scan } = await configuredRepositoryKnowledgeScan(
    repositoryRoot,
    options,
  );
  return { manifest, policy, scan };
}

/** Complete inventory for operations that certify or materialize repository currency. */
export async function scanCompleteConfiguredRepositoryKnowledge<
  Unit extends RepositorySourceUnitIdentity = RepositorySourceUnit,
>(
  repositoryRoot: string,
  options: Parameters<typeof scanConfiguredRepositoryKnowledge<Unit>>[1] = {},
): ReturnType<typeof scanConfiguredRepositoryKnowledge<Unit>> {
  const configured = await scanConfiguredRepositoryKnowledge(repositoryRoot, options);
  assertCompleteRepositoryKnowledgeScan(repositoryRoot, configured.scan);
  return configured;
}
