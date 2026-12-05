import { documentFreshnessKind } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { documentFreshnessSummarySet } from "./document-freshness-summary-set.js";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";

/** ADR-0716 section 6: the summary set with each document's margin over the threshold. */
export interface DocumentFreshnessSummaryStatus {
  minimumAreas: number;
  documents: Array<{ documentPath: string; areas: number; margin: number }>;
}

/**
 * The summary set derived from the web that describes HEAD, for `lervo knowledge freshness
 * status`. A margin of 0 means one removed link takes the document out of the set. Null when the
 * web cannot be read or built.
 */
export async function documentFreshnessSummaryStatus(
  root: string,
): Promise<DocumentFreshnessSummaryStatus | null> {
  try {
    const web = await readCurrentRelationWeb(root);
    const { recordRoots, summaryMinimumAreas } = documentFreshnessPolicy(
      await loadRepositoryKnowledgePolicy(root).catch(() => ({})),
    );
    const living = (path: string) =>
      documentFreshnessKind({
        path,
        recordRoots,
        historical: web.documents.get(path)?.historical ?? false,
        toolGenerated: path.startsWith(`${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`),
      }) === "living";
    return {
      minimumAreas: summaryMinimumAreas,
      documents: documentFreshnessSummarySet({
        web,
        living,
        minimumAreas: summaryMinimumAreas,
      }).map((item) => ({ ...item, margin: item.areas - summaryMinimumAreas })),
    };
  } catch {
    return null;
  }
}
