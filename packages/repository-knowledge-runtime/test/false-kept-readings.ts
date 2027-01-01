import {
  inspectRepositoryKnowledgeCurrency,
  lintRepositoryKnowledge,
  loadStoredConcepts,
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  snapshotConfiguredKeepingFiles,
  type KnowledgeLintResult,
} from "@lervo/repository-knowledge";

/** What a check says of the repository; how its readings were stored is not part of that. */
function said({ unstoredPreparationCaches: _stored, ...result }: KnowledgeLintResult) {
  return result;
}

/**
 * The write census exempts the readings that a document check and the discovery keep because none stands in for bytes that
 * are no longer there. This asks for the proof: what goes on from them has to name the snapshot,
 * the findings, the concepts, and the currency that reading every file gives. Names the parts that differ.
 */
export async function falseKeptReadings(root: string): Promise<string[]> {
  const keptReadings = await scanConfiguredKeepingFiles(root);
  const kept = {
    concepts: keptReadings.preparedConcepts?.concepts,
    currency: await inspectRepositoryKnowledgeCurrency(root, { keptReadings }),
    snapshotId: (await snapshotConfiguredKeepingFiles(root)).snapshotId,
    ...said(await lintRepositoryKnowledge(root, { preparationCache: "reuse" })),
  };
  const whole = {
    concepts: await loadStoredConcepts(root),
    currency: await inspectRepositoryKnowledgeCurrency(root),
    snapshotId: (await scanConfiguredRepositoryKnowledge(root)).scan.snapshotId,
    ...said(await lintRepositoryKnowledge(root)),
  };
  return (Object.keys(whole) as (keyof typeof whole)[])
    .filter((key) => JSON.stringify(kept[key]) !== JSON.stringify(whole[key]))
    .map((key) => `kept readings: ${key} is not what the files say`);
}
