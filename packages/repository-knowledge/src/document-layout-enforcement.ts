import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { assertCompleteRepositoryKnowledgeScan } from "./scan-coverage.js";
import {
  createDocumentLayoutPermit,
  describeDocumentLayoutFinding,
  evaluateDocumentLayout,
  type DocumentLayoutEvaluation,
  type DocumentLayoutOperation,
  type DocumentLayoutPermit,
  type DocumentLayoutSnapshotEntry,
} from "@lervo/documents";
import { loadDecisionTaxonomy, loadProjectManifest } from "@lervo/project";

import { stableId } from "./integrity.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { withGeneratedInstructionCapacity } from "./generated-instruction-capacity.js";
import { providerSurfaceRoles } from "./provider-surface-descriptors.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import {
  RepositoryKnowledgeError,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
} from "./types.js";

export interface RepositoryDocumentOperation {
  path: string;
  action: "create" | "update" | "delete" | "move" | "move_update" | "unchanged" | "conflict";
  destinationPath?: string;
  expectedCurrentHash?: string;
  desiredHash?: string;
}

const documentPath = /\.mdx?$/iu;

function layoutOperation(operation: RepositoryDocumentOperation): DocumentLayoutOperation | null {
  if (operation.action === "unchanged" || operation.action === "conflict") return null;
  const operationId = stableId("kdoclayoutop", {
    action: operation.action,
    path: operation.path,
    destinationPath: operation.destinationPath,
    expectedCurrentHash: operation.expectedCurrentHash,
    desiredHash: operation.desiredHash,
  });
  if (operation.action === "delete") return { operationId, action: "delete", path: operation.path };
  if (operation.action === "move" || operation.action === "move_update") {
    if (operation.destinationPath === undefined)
      throw new RepositoryKnowledgeError(
        "knowledge_plan_stale",
        "A document move has no destination path.",
      );
    return {
      operationId,
      action: operation.action,
      path: operation.path,
      destinationPath: operation.destinationPath,
      contentHash: operation.desiredHash ?? operation.expectedCurrentHash ?? "",
    };
  }
  return {
    operationId,
    action: operation.action,
    path: operation.path,
    contentHash: operation.desiredHash ?? "",
  };
}

/**
 * Whether the repository holds a document Lervo generated and the scanner would still read. A
 * configured scan leaves generated paths out, while a directory's capacity counts every document.
 */
async function holdsGeneratedDocument(
  root: string,
  policy: RepositoryKnowledgePolicy,
): Promise<boolean> {
  const excluded = compileKnowledgeScannerExclusion(policy);
  const documents = [...(await recordedGeneratedKnowledgePaths(root))].filter(
    (path) => documentPath.test(path) && !excluded(path),
  );
  const present = await Promise.all(
    documents.map((path) =>
      lstat(resolve(root, path)).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
          throw error;
        },
      ),
    ),
  );
  return present.includes(true);
}

export async function evaluateCurrentRepositoryDocumentLayout(input: {
  repositoryRoot: string;
  operations: readonly RepositoryDocumentOperation[];
  requireComplete?: boolean;
  /** A configured scan of the same read-only inspection; it saves a second read of every file. */
  preparedScan?: RepositoryKnowledgeScan;
}): Promise<DocumentLayoutEvaluation> {
  const [manifest, sourcePolicy, taxonomy] = await Promise.all([
    loadProjectManifest(input.repositoryRoot),
    loadRepositoryKnowledgePolicy(input.repositoryRoot),
    loadDecisionTaxonomy(input.repositoryRoot),
  ]);
  const prepared =
    input.preparedScan === undefined ||
    (await holdsGeneratedDocument(input.repositoryRoot, sourcePolicy))
      ? undefined
      : input.preparedScan;
  const scan =
    prepared ??
    (await scanRepositoryKnowledge({
      repositoryRoot: input.repositoryRoot,
      projectId: manifest.projectId,
      policy: sourcePolicy,
    }));
  if (input.requireComplete) assertCompleteRepositoryKnowledgeScan(input.repositoryRoot, scan);
  const snapshot: DocumentLayoutSnapshotEntry[] = scan.sources.flatMap((source) =>
    source.status === "included" && documentPath.test(source.path) && source.contentHash !== null
      ? [{ path: source.path, contentHash: source.contentHash, ownership: "user" as const }]
      : [],
  );
  return evaluateDocumentLayout({
    snapshot,
    operations: input.operations.flatMap((operation) => {
      const converted = layoutOperation(operation);
      return converted === null ? [] : [converted];
    }),
    policy: withGeneratedInstructionCapacity(taxonomy.documentPolicy.capacity),
    roles: [...taxonomy.documentPolicy.roles, ...providerSurfaceRoles()],
  });
}

export async function authorizeCurrentRepositoryDocumentLayout(input: {
  repositoryRoot: string;
  operations: readonly RepositoryDocumentOperation[];
  now?: Date;
  /** Only for a plan whose caller prepared the scan; an apply reads the files as they are now. */
  preparedScan?: RepositoryKnowledgeScan;
}): Promise<DocumentLayoutPermit | null> {
  const hasDocumentMutation = input.operations.some(
    (operation) =>
      !["unchanged", "conflict"].includes(operation.action) &&
      (documentPath.test(operation.path) || documentPath.test(operation.destinationPath ?? "")),
  );
  if (!hasDocumentMutation) return null;
  const evaluation = await evaluateCurrentRepositoryDocumentLayout({
    ...input,
    requireComplete: true,
  });
  if (evaluation.status === "blocked") {
    const blocker = evaluation.blockers[0]!;
    throw new RepositoryKnowledgeError(
      blocker.code,
      `The projected repository document layout is blocked by ${describeDocumentLayoutFinding(blocker)}.`,
    );
  }
  return createDocumentLayoutPermit(evaluation, input.now);
}

export { describeDocumentLayoutFinding };
