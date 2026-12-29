import { assertCompleteRepositoryKnowledgeScan } from "./scan-coverage.js";
import {
  createDocumentLayoutPermit,
  describeDocumentLayoutFinding,
  evaluateDocumentLayout,
  type DocumentLayoutEvaluation,
  type DocumentLayoutOperation,
  type DocumentLayoutPermit,
} from "@lervo/documents";
import { loadDecisionTaxonomy, loadProjectManifest } from "@lervo/project";

import {
  documentLayoutSnapshot,
  documentPath,
  generatedDocumentsLeftOut,
} from "./document-layout-snapshot.js";
import { stableId } from "./integrity.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { withGeneratedInstructionCapacity } from "./generated-instruction-capacity.js";
import { providerSurfaceRoles } from "./provider-surface-descriptors.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import {
  RepositoryKnowledgeError,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "./types.js";

export interface RepositoryDocumentOperation {
  path: string;
  action: "create" | "update" | "delete" | "move" | "move_update" | "unchanged" | "conflict";
  destinationPath?: string;
  expectedCurrentHash?: string;
  desiredHash?: string;
}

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

export async function evaluateCurrentRepositoryDocumentLayout(input: {
  repositoryRoot: string;
  operations: readonly RepositoryDocumentOperation[];
  requireComplete?: boolean;
  /** A configured scan of the same read-only inspection; it saves a second read of every file. */
  preparedScan?: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
}): Promise<DocumentLayoutEvaluation> {
  const [manifest, sourcePolicy, taxonomy] = await Promise.all([
    loadProjectManifest(input.repositoryRoot),
    loadRepositoryKnowledgePolicy(input.repositoryRoot),
    loadDecisionTaxonomy(input.repositoryRoot),
  ]);
  // The coverage of a scan that left documents out does not say that they fit the budget too.
  const prepared =
    input.preparedScan === undefined ||
    (input.requireComplete === true && generatedDocumentsLeftOut(input.preparedScan).length > 0)
      ? undefined
      : input.preparedScan;
  const evaluated = async (scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>) => {
    if (input.requireComplete) assertCompleteRepositoryKnowledgeScan(input.repositoryRoot, scan);
    return documentLayoutSnapshot({ root: input.repositoryRoot, policy: sourcePolicy, scan });
  };
  const snapshot =
    (prepared === undefined ? null : await evaluated(prepared)) ??
    (await evaluated(
      await scanRepositoryKnowledge({
        repositoryRoot: input.repositoryRoot,
        projectId: manifest.projectId,
        policy: sourcePolicy,
      }),
    ))!;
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
  preparedScan?: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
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
