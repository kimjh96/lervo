import { execFileSync } from "node:child_process";

/**
 * Requests an hour that optional work leaves on this repository's Actions token for release
 * approval and tagging (ADR-0704). Every workflow shares the token's hour. GitHub documents
 * 1,000 requests for `GITHUB_TOKEN`; on 2026-12-06 it reported at least 4,000 left (ADR-0718,
 * Limits), so code reads the budget instead of assuming one. On 2026-12-04 the token ran out and release
 * preparation failed to admit or tag four times. One release path, from admission through
 * candidate, tag and matrix publication, makes under 100 requests. The reserve covers a few of
 * them in the same hour.
 */
export const GITHUB_API_RELEASE_RESERVE = 250;

/**
 * The token's core budget, `{ remaining, limit, reset }`, or null when it cannot be read. GitHub
 * does not count a read of `rate_limit` against the budget.
 */
export function readGitHubApiBudget({
  run = () => execFileSync("gh", ["api", "rate_limit"], { encoding: "utf8" }),
} = {}) {
  try {
    const { remaining, limit, reset } = JSON.parse(run()).resources?.core ?? {};
    return Number.isSafeInteger(remaining) ? { remaining, limit, reset } : null;
  } catch {
    return null;
  }
}

/**
 * How many requests optional work may still make without spending the release reserve. A budget
 * that could not be read allows none.
 */
export function spendableGitHubApi(budget, reserve = GITHUB_API_RELEASE_RESERVE) {
  return budget === null ? 0 : Math.max(0, budget.remaining - reserve);
}
