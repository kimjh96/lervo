import {
  lintRepositoryKnowledge,
  scanConfiguredRepositoryKnowledge,
  snapshotConfiguredKeepingFiles,
  type KnowledgeLintResult,
} from "@lervo/repository-knowledge";

/** What a check says of the repository; how its readings were stored is not part of that. */
function said({ unstoredPreparationCaches: _stored, ...result }: KnowledgeLintResult) {
  return result;
}

/**
 * The write census exempts the readings a document check keeps because none stands in for bytes that
 * are no longer there. This asks for the proof: what goes on from them has to name the snapshot and
 * the findings that reading every file gives. Names the parts that differ.
 */
export async function falseKeptReadings(root: string): Promise<string[]> {
  const kept = {
    snapshotId: (await snapshotConfiguredKeepingFiles(root)).snapshotId,
    ...said(await lintRepositoryKnowledge(root, { preparationCache: "reuse" })),
  };
  const whole = {
    snapshotId: (await scanConfiguredRepositoryKnowledge(root)).scan.snapshotId,
    ...said(await lintRepositoryKnowledge(root)),
  };
  return (Object.keys(whole) as (keyof typeof whole)[])
    .filter((key) => JSON.stringify(kept[key]) !== JSON.stringify(whole[key]))
    .map((key) => `kept readings: ${key} is not what the files say`);
}
