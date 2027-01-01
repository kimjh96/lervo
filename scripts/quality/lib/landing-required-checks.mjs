// The checks `main` requires of a landing, as GitHub names them (ADR-1047). GitHub says of each check
// whether this pull request needs it, so no list of required checks is kept here.
import { GitHubCallError, PAGE_SIZE } from "./ci-github-rest.mjs";
import { CHECK_STATE } from "./landing-verdict.mjs";

const UNREAD = "landing_checks_unread";
const QUERY = `query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) { nodes { commit { statusCheckRollup {
        contexts(first: ${PAGE_SIZE}, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            __typename
            ... on CheckRun { name status conclusion startedAt completedAt isRequired(pullRequestNumber: $number) }
            ... on StatusContext { context state createdAt isRequired(pullRequestNumber: $number) }
          }
        }
      } } } }
    }
  }
}`;

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"]);
const PENDING = new Set(["PENDING", "EXPECTED"]);

/** GitHub's word for a result as a `CHECK_STATE`; the rest, such as `CANCELLED`, gave no verdict. */
function stateOf(result) {
  if (PASSED.has(result)) return CHECK_STATE.passed;
  if (FAILED.has(result)) return CHECK_STATE.failed;
  return PENDING.has(result) ? CHECK_STATE.pending : CHECK_STATE.stopped;
}

/** The check a `CheckRun` or `StatusContext` node is: its name, its `CHECK_STATE`, and when it changed. */
export function requiredCheck(node) {
  if (node.__typename === "StatusContext")
    return { name: node.context, state: stateOf(node.state), at: node.createdAt };
  return {
    name: node.name,
    state: node.status === "COMPLETED" ? stateOf(node.conclusion) : CHECK_STATE.pending,
    at: node.completedAt ?? node.startedAt,
  };
}

/** Each required check run and commit status of pull request `number`, with when it last changed. */
export async function requiredChecksOfPullRequest(api, repository, number) {
  const [owner, name] = repository.split("/");
  const required = [];
  for (let after = null; ;) {
    const answer = await api("graphql", {
      method: "POST",
      body: { query: QUERY, variables: { owner, name, number, after } },
    });
    const commit = answer?.data?.repository?.pullRequest?.commits?.nodes?.[0]?.commit;
    if (answer?.errors?.length || !commit) {
      const cause = answer?.errors?.map(({ message }) => message).join("; ");
      throw new GitHubCallError(`${UNREAD}: ${cause ?? "no commit"}`, 200);
    }
    // A commit on which no check reported yet has no list.
    const contexts = commit.statusCheckRollup?.contexts ?? { nodes: [] };
    required.push(...contexts.nodes.filter(({ isRequired }) => isRequired).map(requiredCheck));
    if (!contexts.pageInfo?.hasNextPage) return required;
    after = contexts.pageInfo.endCursor;
  }
}
