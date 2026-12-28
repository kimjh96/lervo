import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { GitHubCallError } from "../lib/ci-github-rest.mjs";
import { requiredChecksOfPullRequest } from "../lib/landing-required-checks.mjs";

const repository = "kimjh96/lervo";

/**
 * GitHub's answer for `nodes`, `pageSize` at a time. Each node carries only the fields its `... on
 * Type` fragment selects, and `isRequired` only when the query asks it for this pull request, so a
 * change of the query's text changes the answer as it would on GitHub.
 */
function api(nodes, { pageSize = 100, number = 7 } = {}) {
  return async (path, { method, body: { query, variables } }) => {
    assert.deepEqual([path, method], ["graphql", "POST"]);
    assert.deepEqual([variables.owner, variables.name], ["kimjh96", "lervo"]);
    assert.match(query, /pullRequest\(number: \$number\)/u);
    assert.match(query, /commits\(last: 1\)/u);
    assert.match(query, /contexts\(first: 100, after: \$after\)/u);
    const fields = Object.fromEntries(
      [...query.matchAll(/\.\.\. on (\w+) \{([^}]*)\}/gu)].map(([, type, text]) => [type, text]),
    );
    const answered = nodes.map((node) => {
      const selected = fields[node.__typename];
      const entries = Object.entries(node).filter(([name]) => selected.includes(name));
      const asks = selected.includes("isRequired(pullRequestNumber: $number)");
      const isRequired = asks && variables.number === number && node.required;
      return { __typename: node.__typename, ...Object.fromEntries(entries), isRequired };
    });
    const start = Number(variables.after ?? 0);
    const end = start + pageSize;
    const contexts = {
      pageInfo: { hasNextPage: end < nodes.length, endCursor: String(end) },
      nodes: answered.slice(start, end),
    };
    const commit = { statusCheckRollup: nodes.length === 0 ? null : { contexts } };
    return { data: { repository: { pullRequest: { commits: { nodes: [{ commit }] } } } } };
  };
}
const check = (name, status, conclusion, extra = {}) => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  startedAt: "s",
  completedAt: status === "COMPLETED" ? "c" : null,
  required: true,
  ...extra,
});
const status = (context, state) => ({
  __typename: "StatusContext",
  context,
  state,
  createdAt: "t",
  required: true,
});
const read = (nodes, options) =>
  requiredChecksOfPullRequest(api(nodes, options), repository, options?.number ?? 7);

describe("the checks GitHub requires of a landing (ADR-1047)", () => {
  it("keeps the required check runs and statuses, on every page", async () => {
    const nodes = [
      check("secrets", "COMPLETED", "FAILURE"),
      check("lint", "COMPLETED", "FAILURE", { required: false }),
      check("quality", "IN_PROGRESS", null),
      status("quality", "PENDING"),
    ];
    for (const pageSize of [100, 1])
      assert.deepEqual(await read(nodes, { pageSize }), [
        { name: "secrets", state: "failed", at: "c" },
        { name: "quality", state: "pending", at: "s" },
        { name: "quality", state: "pending", at: "t" },
      ]);
  });

  it("reads every result GitHub gives", async () => {
    const states = {
      passed: ["SUCCESS", "NEUTRAL", "SKIPPED"],
      failed: ["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"],
      stopped: ["CANCELLED", "STALE"],
    };
    for (const [state, conclusions] of Object.entries(states))
      for (const conclusion of conclusions)
        assert.equal((await read([check("a", "COMPLETED", conclusion)]))[0].state, state);
    const statuses = { SUCCESS: "passed", ERROR: "failed", FAILURE: "failed", EXPECTED: "pending" };
    for (const [given, state] of Object.entries(statuses))
      assert.equal((await read([status("a", given)]))[0].state, state);
  });

  it("reads no check before one reported, and fails with its own code when GitHub does not answer", async () => {
    assert.deepEqual(await read([]), []);
    for (const answer of [{ errors: [{ message: "timeout" }] }, { data: { repository: null } }])
      await assert.rejects(
        requiredChecksOfPullRequest(async () => answer, repository, 7),
        (error) =>
          error instanceof GitHubCallError && /^landing_checks_unread: /u.test(error.message),
      );
  });
});
