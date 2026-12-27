// What a landing reads from and writes to GitHub (ADR-1047). The branch is built with GitHub's own
// merges, so no checkout and no worktree is needed on the machine that drives it.
import { GitHubCallError } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW, headRuns } from "./ci-main-moved-head-runs.mjs";
import { requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { openPullRequestNodes } from "./ci-open-pull-requests.mjs";
import { LANDING_CONTEXT, isLandingBranch, parseRequest } from "./landing-queue.mjs";

const QUEUE_FIELDS = `number title isDraft isCrossRepository headRefName headRefOid mergeStateStatus commits(last: 1) { nodes { commit { oid status { context(name: ${JSON.stringify(LANDING_CONTEXT)}) { state description } } } } }`;
// GitHub refuses a description longer than 140 characters.
const DESCRIPTION_LIMIT = 140;
const refused = (error, ...statuses) =>
  error instanceof GitHubCallError && statuses.includes(error.status);

export function landingGitHub({ api, repository }) {
  const at = (path) => `repos/${repository}/${path}`;
  const post = (path, body) => api(at(path), { method: "POST", body });
  const deleteBranch = async (branch) => {
    try {
      await api(at(`git/refs/heads/${branch}`), { method: "DELETE" });
    } catch (error) {
      // GitHub deletes a merged branch itself, and another driver may have been first.
      if (!refused(error, 404, 422)) throw error;
    }
  };

  return {
    pullRequest: (number) => api(at(`pulls/${number}`)),
    deleteBranch,

    /** The heads that ask to land, and the open landings, oldest first. */
    async queue() {
      const nodes = (
        await openPullRequestNodes(api, repository, {
          fields: QUEUE_FIELDS,
          code: "landing_queue_unread",
        })
      ).map((node) => ({
        number: node.number,
        title: node.title,
        head: node.headRefOid,
        branch: node.headRefName,
        draft: node.isDraft,
        fork: node.isCrossRepository,
        mergeState: node.mergeStateStatus,
        request: parseRequest(node.commits?.nodes?.[0]?.commit?.status?.context),
      }));
      // Anyone can open a pull request from a fork, whatever its branch is called.
      const isLanding = ({ branch, fork }) => !fork && isLandingBranch(branch);
      return {
        requests: nodes
          .filter((node) => node.request && !node.draft && !isLanding(node))
          .map(({ request, ...node }) => ({ ...node, ...request })),
        landings: nodes.filter(isLanding).toSorted((left, right) => left.number - right.number),
      };
    },

    /** Whether the required check ever passed on `head`. */
    async passed(head) {
      return (await requiredChecksOf(api, repository, head)).passed;
    },

    /** The newest status of the landing context on `head`, or null. */
    async landingStatus(head) {
      const { statuses } = await api(at(`commits/${head}/status?per_page=100`));
      return statuses.find(({ context }) => context === LANDING_CONTEXT) ?? null;
    },

    async writeStatus(head, state, description) {
      await post(`statuses/${head}`, {
        state,
        context: LANDING_CONTEXT,
        description: description.slice(0, DESCRIPTION_LIMIT),
      });
    },

    /** The newest Code quality run of `head`, or null before GitHub started one. */
    async newestRun(head) {
      const runs = await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head);
      return runs.toSorted((left, right) => right.id - left.id)[0] ?? null;
    },

    /** The commit `main` is on. */
    async mainHead() {
      return (await api(at(`git/ref/heads/${MAIN_BRANCH}`))).object.sha;
    },

    async createBranch(branch, sha) {
      await post("git/refs", { ref: `refs/heads/${branch}`, sha });
    },

    /** Merges `head` into `branch`: `joined`, `contained` when it is already there, or `conflicts`. */
    async join(branch, head, message) {
      try {
        const merge = await post("merges", { base: branch, head, commit_message: message });
        return merge === null ? "contained" : "joined";
      } catch (error) {
        if (refused(error, 409)) return "conflicts";
        throw error;
      }
    },

    async open({ branch, title, body }) {
      return post("pulls", { head: branch, base: MAIN_BRANCH, title, body });
    },

    async close(number, branch) {
      await api(at(`pulls/${number}`), { method: "PATCH", body: { state: "closed" } });
      await deleteBranch(branch);
    },

    /** Merges exactly `head`; false when GitHub refuses it for now, as it does for a held head. */
    async merge(number, head) {
      try {
        await api(at(`pulls/${number}/merge`), {
          method: "PUT",
          body: { sha: head, merge_method: "merge" },
        });
        return true;
      } catch (error) {
        if (refused(error, 405, 409)) return false;
        throw error;
      }
    },
  };
}
