import { CI_TEST_SHARD_COUNT, ciTestShardJobName } from "../../lib/ci-test-shard-jobs.mjs";

export const repository = "owner/lervo";
/**
 * Shard jobs of a matrix of `count`; the last one ends with `conclusion`. `ran` lists the shards
 * whose `Run tests` step ran and so must have a ledger.
 */
export const shardJobs = (conclusion = "success", ran = [], count = CI_TEST_SHARD_COUNT) =>
  Array.from({ length: count }, (_, index) => index + 1).map((shard) => ({
    name: ciTestShardJobName(shard, count),
    conclusion: shard === count ? conclusion : "success",
    started_at: "2026-11-15T11:00:00Z",
    completed_at: "2026-11-15T11:10:00Z",
    steps: ran.includes(shard) ? [{ name: "Run tests", conclusion: "success" }] : [],
  }));
/** One completed pull request run as the Actions API lists it. */
export const runOf = (id, overrides = {}) => ({
  id,
  run_attempt: 1,
  path: ".github/workflows/code-quality.yml",
  status: "completed",
  event: "pull_request",
  head_branch: "feature",
  repository: { full_name: repository },
  head_repository: { full_name: repository },
  created_at: `2026-11-15T0${id % 10}:00:00Z`,
  updated_at: "2026-11-15T10:00:00Z",
  ...overrides,
});

// A token with every request of its hour left.
export const fullBudget = () => ({ remaining: 1000, limit: 1000, reset: 0 });
