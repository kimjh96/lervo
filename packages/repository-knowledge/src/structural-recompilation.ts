// The generated publications of a repository whose documents a plan changes.
import { createKnowledgeMigrationPlanForScan } from "./compiler.js";
import { heldConceptFiles, type HeldConceptRegistryItem } from "./concept-registry-holds.js";
import {
  RepositoryKnowledgeError,
  type KnowledgeMigrationPlan,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "./types.js";

/** What a plan says when the generated files cannot follow each kind of document change. */
const UNSAFE_PUBLICATION_MESSAGES = {
  move: "Generated publications cannot be updated safely after the move.",
  split: "Generated publications cannot be updated safely after the split.",
  merge: "Generated publications cannot be updated safely after the merge.",
  document_split: "Generated publications cannot be updated safely after the document split.",
} as const;

/**
 * Compiles the publications of the scan a document change leads to. The plan stops when one of them
 * cannot be written safely, so a document never changes without what is generated from it.
 */
export async function recompileAfterDocumentChange(input: {
  root: string;
  /** The scan after the change. It holds the text of every document. */
  virtualScan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  held: ReadonlyArray<HeldConceptRegistryItem>;
  change: keyof typeof UNSAFE_PUBLICATION_MESSAGES;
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
      UNSAFE_PUBLICATION_MESSAGES[input.change],
    );
  return structural;
}
