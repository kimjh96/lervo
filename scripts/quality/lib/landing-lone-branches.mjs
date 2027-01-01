// The open landings of one head (ADR-1214). Such a landing has no pull request: it is a branch whose
// commit joins the head on `main`, and that commit says the rest. Its first parent is the commit of
// `main`, its second parent the head, and its commit status the verdict of its check.
import { GitHubCallError } from "./ci-github-rest.mjs";
import { REQUIRED_CHECK } from "./ci-main-moved.mjs";
import { LONE_BRANCH_PREFIX } from "./landing-queue.mjs";
import { requiredCheck } from "./landing-required-checks.mjs";

/** One is open at a time; more are left by steps that were cut off, and each step closes them. */
const BRANCHES_READ = 20;
const UNREAD = "landing_lone_unread";
const QUERY = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: ${JSON.stringify(`refs/heads/${LONE_BRANCH_PREFIX}`)}, first: ${BRANCHES_READ}) {
      nodes { name target { ... on Commit {
        oid committedDate parents(first: 2) { nodes { oid } }
        status { context(name: ${JSON.stringify(REQUIRED_CHECK)}) { __typename context state createdAt } }
      } } }
    }
  }
}`;

/**
 * Each such branch with its `head`, the commit of `main` and the head it `joined`, when it was made,
 * and its required `checks`. A step that was cut off before it joined one leaves the branch at a commit
 * of `main`. `joined` is then what that commit itself joined, or undefined, and no head waits for it.
 */
export async function loneBranches(api, repository) {
  const [owner, name] = repository.split("/");
  const answer = await api("graphql", {
    method: "POST",
    body: { query: QUERY, variables: { owner, name } },
  });
  const nodes = answer?.data?.repository?.refs?.nodes;
  if (answer?.errors?.length || !nodes) {
    const cause = answer?.errors?.map(({ message }) => message).join("; ");
    throw new GitHubCallError(`${UNREAD}: ${cause ?? "no list of branches"}`, 200);
  }
  return nodes.map(({ name: branch, target }) => {
    const [main, joined] = target.parents.nodes.map(({ oid }) => oid);
    const verdict = target.status?.context;
    return {
      branch: `${LONE_BRANCH_PREFIX}${branch}`,
      head: target.oid,
      ...{ main, joined },
      openedAt: target.committedDate,
      checks: verdict ? [requiredCheck(verdict)] : [],
    };
  });
}
