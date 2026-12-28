// What a landing reads from and writes to GitHub (ADR-1047). The branch is built with GitHub's own
// merges, so no checkout and no worktree is needed on the machine that drives it.
import { GitHubCallError, STATUS_DESCRIPTION_LIMIT } from "./ci-github-rest.mjs";
import { requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { CODE_QUALITY_WORKFLOW, headRuns } from "./ci-main-moved-head-runs.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { openPullRequestNodes } from "./ci-open-pull-requests.mjs";
import { LANDING_CONTEXT } from "./landing-queue.mjs";
import { requiredChecksOfPullRequest } from "./landing-required-checks.mjs";
import { newestRunOfHead } from "./landing-run.mjs";

const QUEUE_FIELDS = `number title isDraft isCrossRepository headRefName headRefOid mergeStateStatus commits(last: 1) { nodes { commit { oid status { context(name: ${JSON.stringify(LANDING_CONTEXT)}) { state description } } } } }`;
// The most contexts GitHub lists on one page.
const STATUSES_PER_PAGE = 100;
const refused = (error, ...statuses) =>
  error instanceof GitHubCallError && statuses.includes(error.status);
/** A refusal of this one call: no network failure, no HTTP 5xx, and no spent rate limit. */
const refusedCall = (error) =>
  error instanceof GitHubCallError &&
  error.status >= 400 &&
  error.status < 500 &&
  !error.rateLimited;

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

  /** Stops the Code quality runs of `head` that go on; GitHub does not when a pull request closes. */
  const cancelRuns = async (head) => {
    for (const { id, status } of await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head)) {
      if (status === "completed") continue;
      try {
        await post(`actions/runs/${id}/cancel`);
      } catch (error) {
        // The run ended in the meantime.
        if (!refused(error, 409)) throw error;
      }
    }
  };

  /** GitHub's merge of `head` into `branch`, as the outcome of `join`; anything else throws. */
  const mergeInto = async (branch, head, message) => {
    try {
      const merge = await post("merges", { base: branch, head, commit_message: message });
      return { outcome: merge === null ? "contained" : "joined" };
    } catch (error) {
      if (refused(error, 409)) return { outcome: "conflicts" };
      throw error;
    }
  };

  return {
    pullRequest: (number) => api(at(`pulls/${number}`)),
    deleteBranch,

    /** The open pull requests into `main`, each with the landing status of its head. */
    async openPullRequests() {
      const nodes = await openPullRequestNodes(api, repository, {
        fields: QUEUE_FIELDS,
        code: "landing_queue_unread",
      });
      return nodes.map((node) => ({
        number: node.number,
        title: node.title,
        head: node.headRefOid,
        branch: node.headRefName,
        draft: node.isDraft,
        fork: node.isCrossRepository,
        mergeState: node.mergeStateStatus,
        status: node.commits?.nodes?.[0]?.commit?.status?.context ?? null,
      }));
    },

    /** Whether the required check ever passed on `head`. */
    async passed(head) {
      return (await requiredChecksOf(api, repository, head)).passed;
    },

    /** The newest status of the landing context on `head`, or null. */
    async landingStatus(head) {
      const { statuses } = await api(at(`commits/${head}/status?per_page=${STATUSES_PER_PAGE}`));
      return statuses.find(({ context }) => context === LANDING_CONTEXT) ?? null;
    },

    async writeStatus(head, state, description) {
      await post(`statuses/${head}`, {
        state,
        context: LANDING_CONTEXT,
        description: description.slice(0, STATUS_DESCRIPTION_LIMIT),
      });
    },

    /** The newest Code quality run of `head`, or null; see `newestRunOfHead`. */
    newestRun: (head) => newestRunOfHead(api, repository, head),

    /** The checks GitHub requires of pull request `number`, each with its state. */
    requiredChecks: (number) => requiredChecksOfPullRequest(api, repository, number),

    /** Starts the ended run `runId` again; false when GitHub refuses it. */
    async rerun(runId) {
      try {
        await post(`actions/runs/${runId}/rerun`);
        return true;
      } catch (error) {
        if (refusedCall(error)) return false;
        throw error;
      }
    },

    /** The commit `main` is on. */
    async mainHead() {
      return (await api(at(`git/ref/heads/${MAIN_BRANCH}`))).object.sha;
    },

    /** Creates `branch` at `sha`; false when it exists already. */
    async createBranch(branch, sha) {
      try {
        await post("git/refs", { ref: `refs/heads/${branch}`, sha });
        return true;
      } catch (error) {
        if (!refused(error, 422)) throw error;
        // GitHub answers 422 for other reasons too; a branch that is not there throws here.
        await api(at(`git/ref/heads/${branch}`));
        return false;
      }
    },

    /**
     * Merges `head` into `branch`. The `outcome` is `joined`, `contained` when it is already there,
     * `conflicts`, or `refused` with GitHub's HTTP `status`: GitHub refused this head twice while it
     * still answered for the branch, so neither the branch nor the login's limits are the reason.
     */
    async join(branch, head, message) {
      try {
        return await mergeInto(branch, head, message);
      } catch (error) {
        if (!refusedCall(error)) throw error;
      }
      await api(at(`git/ref/heads/${branch}`));
      try {
        return await mergeInto(branch, head, message);
      } catch (error) {
        if (!refusedCall(error)) throw error;
        return { outcome: "refused", status: error.status };
      }
    },

    async open({ branch, title, body }) {
      return post("pulls", { head: branch, base: MAIN_BRANCH, title, body });
    },

    /** Closes a landing, deletes its branch, and stops its checks, which decide nothing any more. */
    async close({ number, branch, head }) {
      await api(at(`pulls/${number}`), { method: "PATCH", body: { state: "closed" } });
      await deleteBranch(branch);
      await cancelRuns(head);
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
