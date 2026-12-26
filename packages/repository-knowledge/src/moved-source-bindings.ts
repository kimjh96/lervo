import { canonicalJson, sha256 } from "./integrity.js";
import type { LoadedDocumentMoveLineage } from "./source-lineage.js";
import {
  RepositoryKnowledgeError,
  type RepositorySource,
  type RepositorySourceUnitIdentity,
} from "./types.js";

/**
 * A move lineage binds the units of the bytes it moved. While a moved document still holds those
 * bytes, its units must be the bound ones; one that was edited since is not compared.
 */
export function assertMovedSourceBindings(
  records: readonly LoadedDocumentMoveLineage[],
  included: readonly Pick<RepositorySource, "path" | "sourceId" | "contentHash">[],
  units: readonly Pick<RepositorySourceUnitIdentity, "sourceId" | "unitId">[],
): void {
  for (const lineage of records.filter((item) => item.activeTerminal)) {
    const source = included.find((item) => item.path === lineage.value.toPath);
    if (source?.contentHash !== lineage.value.sourceContentHash) continue;
    const sourceUnitIds = units
      .filter((item) => item.sourceId === source.sourceId)
      .map((item) => item.unitId)
      .sort();
    const bindingDigest = sha256(canonicalJson(sourceUnitIds));
    if (
      sourceUnitIds.length !== lineage.value.sourceUnitCount ||
      bindingDigest !== lineage.value.sourceUnitBindingDigest
    ) {
      throw new RepositoryKnowledgeError(
        "knowledge_source_unsafe",
        `The document move lineage ${lineage.value.lineageId} source-unit binding differs from the current exact moved bytes (${sourceUnitIds.length}/${lineage.value.sourceUnitCount}, ${bindingDigest}/${lineage.value.sourceUnitBindingDigest}).`,
      );
    }
  }
}
