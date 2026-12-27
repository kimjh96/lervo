// Reads one set of GraphQL `fields` for every open pull request into `main`, so what it costs
// follows the open pull requests and not their history.

import { GitHubCallError, PAGE_SIZE } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";

// 1,000 open pull requests; more fails the read instead of leaving some unread.
const OPEN_PAGE_LIMIT = 10;

/**
 * The `fields` of every open pull request into `main`. An answer with errors, without its list, or
 * with more pages than the limit throws an error that starts with `code`.
 */
export async function openPullRequestNodes(api, repository, { fields, code }) {
  const [owner, name] = repository.split("/");
  const query = `query ($owner: String!, $name: String!, $base: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, baseRefName: $base, first: ${PAGE_SIZE}, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${fields} }
    }
  }
}`;
  const nodes = [];
  let after = null;
  for (let page = 0; page < OPEN_PAGE_LIMIT; page += 1) {
    const answer = await api("graphql", {
      method: "POST",
      body: { query, variables: { owner, name, base: MAIN_BRANCH, after } },
    });
    if (answer?.errors?.length)
      throw new GitHubCallError(
        `${code}: ${answer.errors.map(({ message }) => message).join("; ")}`,
        200,
      );
    const pullRequests = answer?.data?.repository?.pullRequests;
    if (!pullRequests) throw new Error(`${code}: no pull request list`);
    nodes.push(...(pullRequests.nodes ?? []));
    if (!pullRequests.pageInfo?.hasNextPage) return nodes;
    after = pullRequests.pageInfo.endCursor;
  }
  throw new Error(`${code}: more than ${OPEN_PAGE_LIMIT * PAGE_SIZE} open pull requests`);
}
