// The generated publications of a repository whose documents a plan changes.
import { createKnowledgeMigrationPlanForScan } from "./compiler.js";
import { heldConceptFiles, type HeldConceptRegistryItem } from "./concept-registry-holds.js";
import {
  RepositoryKnowledgeError,
  type KnowledgeMigrationPlan,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "./types.js";

/**
 * Compiles the publications of the scan a document change leads to. The plan stops when one of them
 * cannot be written safely, so a document never changes without what is generated from it.
 */
export async function recompileAfterDocumentChange(input: {
  root: string;
  /** The scan after the change. It holds the text of every document. */
  virtualScan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  held: ReadonlyArray<HeldConceptRegistryItem>;
  change: "move" | "split" | "merge" | "document split";
}): Promise<KnowledgeMigrationPlan> {
  const structural = await createKnowledgeMigrationPlanForScan({
    repositoryRoot: input.root,
    scan: input.virtualScan,
    documentFacts: undefined,
    mode: "refresh",
    heldOutputPaths: heldConceptFiles(input.held),
  });
  if (
    structural.status !== "ready" ||
    structural.operations.some((item) => item.action === "conflict")
  )
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      `Generated publications cannot be updated safely after the ${input.change}.`,
    );
  return structural;
}
