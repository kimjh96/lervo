/**
 * The Code quality test shard jobs (ADR-0496, amended by ADR-0774). `code-quality.yml` runs
 * `CI_TEST_SHARD_COUNT` shards named `Tests (shard <n>/<count>)`; `code-quality-workflow.test.mjs`
 * pins the matrix to this count. Readers of earlier runs judge a run by its own matrix, whatever
 * its count, so runs from before a count change still read as complete or incomplete. Release
 * admission repeats `holdsEveryCiTestShard` in `scripts/release/lib/ci-release-admission.mjs`,
 * because release scripts may not import quality scripts.
 */
export const CI_TEST_SHARD_COUNT = 6;

/** Matches any shard job name; the groups are the shard and the run's shard count. */
export const CI_TEST_SHARD_JOB = /^Tests \(shard (\d+)\/(\d+)\)$/u;

/**
 * Matches every job that runs test files. A shard of a run that leaves out what older passes prove
 * (ADR-1211) has a name of its own, `Tests without a proof (shard <n>/<count>)`. So every reader that asks for the
 * shards of a whole run finds none there, and only who asks what failed has to know both.
 */
export const CI_TEST_JOB = /^Tests(?: without a proof)? \(shard \d+\/\d+\)$/u;

/** Whether the job `name` runs only the test files without a proof. */
export const leavesProvenOut = (name) => CI_TEST_JOB.test(name) && !CI_TEST_SHARD_JOB.test(name);

/** The step of a shard job that runs the tests, and so must leave a ledger. */
export const CI_TEST_SHARD_STEP = "Run tests";

export const ciTestShardJobName = (shard, count = CI_TEST_SHARD_COUNT) =>
  `Tests (shard ${shard}/${count})`;

/**
 * Whether `names`, the jobs of one run that succeeded, hold every shard of that run's matrix:
 * shards 1 to N of one count N. Names of two counts, or none at all, are not a complete matrix.
 */
export function holdsEveryCiTestShard(names) {
  let count = null;
  const shards = new Set();
  for (const name of names) {
    const match = CI_TEST_SHARD_JOB.exec(name ?? "");
    if (!match) continue;
    if (count !== null && Number(match[2]) !== count) return false;
    count = Number(match[2]);
    shards.add(Number(match[1]));
  }
  if (count === null || count < 1) return false;
  return Array.from({ length: count }, (_, index) => index + 1).every((shard) => shards.has(shard));
}
