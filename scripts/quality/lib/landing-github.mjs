// What a landing reads from and writes to GitHub (ADR-1047): the pull requests, the statuses,
// and the checks. `landing-branches.mjs` builds the branch, and `landing-run.mjs` reads the run.
import { refusedWith, STATUS_DESCRIPTION_LIMIT } from "./ci-github-rest.mjs";
import { requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { openPullRequestNodes } from "./ci-open-pull-requests.mjs";
import { landingBranches } from "./landing-branches.mjs";
import { mainRunsOf } from "./landing-main.mjs";
import { LANDING_CONTEXT, URGENT_CONTEXT } from "./landing-queue.mjs";
import { requiredChecksOfPullRequest } from "./landing-required-checks.mjs";
import { cancelRunsOfHead, newestRunOfHead, rerunRun } from "./landing-run.mjs";

const QUEUE_FIELDS = `number title isDraft isCrossRepository headRefName headRefOid mergeStateStatus commits(last: 1) { nodes { commit { oid status { context(name: ${JSON.stringify(LANDING_CONTEXT)}) { state description targetUrl createdAt } urgency: context(name: ${JSON.stringify(URGENT_CONTEXT)}) { state description } } } } }`;
// The most contexts GitHub lists on one page.
const STATUSES_PER_PAGE = 100;

export function landingGitHub({ api, repository, git }) {
  const at = (path) => `repos/${repository}/${path}`;
  const post = (path, body) => api(at(path), { method: "POST", body });
  const branches = landingBranches({ api, repository, git });

  return {
    pullRequest: (number) => api(at(`pulls/${number}`)),
    ...branches,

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
        urgency: node.commits?.nodes?.[0]?.commit?.status?.urgency ?? null,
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

    /** The statuses of the landing context on `head`, newest first, each page only when it is needed. */
    async *landingStatuses(head) {
      for (let page = 1; ; page += 1) {
        const listed = await api(
          at(`commits/${head}/statuses?per_page=${STATUSES_PER_PAGE}&page=${page}`),
        );
        for (const { context, state, description, target_url: targetUrl } of listed)
          if (context === LANDING_CONTEXT) yield { state, description, targetUrl };
        if (listed.length < STATUSES_PER_PAGE) return;
      }
    },

    pullRequestUrl: (number) => `https://github.com/${repository}/pull/${number}`,

    /** Writes the landing status of `head`; `link` is the page the status opens. */
    async writeStatus(head, state, description, link) {
      await post(`statuses/${head}`, {
        state,
        context: LANDING_CONTEXT,
        description: description.slice(0, STATUS_DESCRIPTION_LIMIT),
        ...(link ? { target_url: link } : {}),
      });
    },

    /** Puts `head` before the others; `description` names why. A pass, so it holds back no merge. */
    async markUrgent(head, description) {
      await post(`statuses/${head}`, { state: "success", context: URGENT_CONTEXT, description });
    },

    /** The newest Code quality run of `head`, or null; see `newestRunOfHead`. */
    newestRun: (head) => newestRunOfHead(api, repository, head),

    /** The newest Code quality push runs of `main`. */
    mainRuns: () => mainRunsOf(api, repository),

    /** Starts the ended run `runId` again; false when GitHub refuses it. */
    rerun: (runId) => rerunRun(api, repository, runId),

    /** The checks GitHub requires of pull request `number`, each with its state. */
    requiredChecks: (number) => requiredChecksOfPullRequest(api, repository, number),

    async open({ branch, title, body }) {
      return post("pulls", { head: branch, base: MAIN_BRANCH, title, body });
    },

    comment: (number, body) => post(`issues/${number}/comments`, { body }),

    /** Closes a landing, deletes its branch, and stops its checks, which decide nothing any more. */
    async close({ number, branch, head }) {
      await api(at(`pulls/${number}`), { method: "PATCH", body: { state: "closed" } });
      await branches.deleteBranch(branch);
      await cancelRunsOfHead(api, repository, head);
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
        if (refusedWith(error, 405, 409)) return false;
        throw error;
      }
    },
  };
}
