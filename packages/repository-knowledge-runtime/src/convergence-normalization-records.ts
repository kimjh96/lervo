// Which normalization records a convergence stage reads (ADR-0687): the checkout's record files
// while the repository holds its knowledge, the store's records once the store holds it.
import {
  inspectConfiguredDocumentNormalization,
  type DocumentNormalizationLifecycleInspection,
  type StoredDocumentNormalizationRecord,
} from "@lervo/repository-knowledge";

import type { ConvergenceRuntimeContext } from "./stage-context.js";

type RecordsContext = Pick<ConvergenceRuntimeContext, "knowledgeStore">;

/** The `storedRecords` option of a normalization read; empty while the repository holds them. */
export async function convergenceNormalizationRecords(
  context: RecordsContext,
): Promise<{ storedRecords?: StoredDocumentNormalizationRecord[] }> {
  return context.knowledgeStore === undefined
    ? {}
    : { storedRecords: await context.knowledgeStore.normalizationRecords() };
}

/** The repository's normalization lifecycle as this stage's records give it. */
export async function inspectConvergenceNormalization(
  context: RecordsContext & Pick<ConvergenceRuntimeContext, "storage">,
): Promise<DocumentNormalizationLifecycleInspection> {
  return inspectConfiguredDocumentNormalization({
    repositoryRoot: context.storage.paths.repositoryRoot,
    ...(await convergenceNormalizationRecords(context)),
  });
}
