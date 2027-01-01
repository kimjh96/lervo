/** The variable that names where a run writes its ledger; without it there is none. */
export const CI_TEST_LEDGER_DIRECTORY = "LERVO_CI_TEST_LEDGER_DIRECTORY";

/**
 * The artifact each Code quality test shard publishes its ledger in (ADR-0565). The workflow
 * writes the same name; `code-quality-workflow.test.mjs` pins it there.
 */
const prefix = "lervo-ci-test-ledger-";
const artifactName = new RegExp(`^${prefix}(\\d+)$`, "u");

/** The `gh run download --pattern` glob of every shard's ledger. */
export const CI_TEST_LEDGER_ARTIFACT_GLOB = `${prefix}*`;

export const ciTestLedgerArtifact = (shard) => `${prefix}${shard}`;

/** The shard whose ledger the artifact `name` holds, or null for another artifact. */
export function ciTestLedgerArtifactShard(name) {
  const match = artifactName.exec(name);
  return match ? Number(match[1]) : null;
}
