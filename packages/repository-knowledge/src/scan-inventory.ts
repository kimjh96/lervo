import type { RepositoryKnowledgeScan, RepositorySource } from "./types.js";

/** How many sources a scan holds of each status, and the bytes of the included ones. */
export function scanInventoryCoverage(
  sources: readonly RepositorySource[],
  coverage: RepositoryKnowledgeScan["coverage"],
): RepositoryKnowledgeScan["inventoryCoverage"] {
  const counts = { included: 0, excluded: 0, unsupported: 0 };
  let includedBytes = 0;
  for (const { status, byteCount } of sources) {
    counts[status] += 1;
    if (status === "included") includedBytes += byteCount;
  }
  return { ...counts, includedBytes, complete: coverage === "complete" };
}
