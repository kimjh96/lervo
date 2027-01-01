// What a landing reads from and writes to GitHub (ADR-1047): the pull requests, the statuses,
// and the checks. `landing-branches.mjs` builds the branch, and `landing-run.mjs` reads the run.
import { refusedCall, STATUS_DESCRIPTION_LIMIT } from "./ci-github-rest.mjs";
import { requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { openPullRequestNodes } from "./ci-open-pull-requests.mjs";
import { landingBranches } from "./landing-branches.mjs";
import { endHolds } from "./landing-holds.mjs";
import { loneBranches } from "./landing-lone-branches.mjs";
import { passedAsLanding } from "./landing-own-pass.mjs";
import { landingChecks, startLandingCheck } from "./ci-landing-check.mjs";
import { CODE_QUALITY_WORKFLOW, headRuns } from "./ci-main-moved-head-runs.mjs";
import { mainRunsOf } from "./landing-main.mjs";
import { LANDING_CONTEXT, URGENT_CONTEXT } from "./landing-queue.mjs";
import { requiredChecksOfPullRequest } from "./landing-required-checks.mjs";
import { cancelRuns, newestOfRuns, rerunRun } from "./landing-run.mjs";

/** The workflow whose runs take the queue's steps. */
const LANDING_WORKFLOW = "landing.yml";
const STEP_RUNS_READ = 10;
/** A head has about ten check suites, and each new run adds one. */
const SUITES_READ = 30;
const QUEUE_FIELDS = `number title isDraft isCrossRepository headRefName headRefOid mergeStateStatus commits(last: 1) { nodes { commit { oid status { context(name: ${JSON.stringify(LANDING_CONTEXT)}) { state description targetUrl createdAt } urgency: context(name: ${JSON.stringify(URGENT_CONTEXT)}) { state description } } checkSuites(last: ${SUITES_READ}) { nodes { status workflowRun { workflow { resourcePath } } } } } } }`;
// The most contexts GitHub lists on one page.
const STATUSES_PER_PAGE = 100;

/** Whether a Code quality run of `commit` goes on. */
const isChecking = (commit) =>
  (commit?.checkSuites?.nodes ?? []).some(
    ({ status, workflowRun }) =>
      status !== "COMPLETED" &&
      workflowRun?.workflow.resourcePath.endsWith(`/${CODE_QUALITY_WORKFLOW}`),
  );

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
        checking: isChecking(node.commits?.nodes?.[0]?.commit),
      }));
    },

    /** The open landings of one head; see `loneBranches`. */
    loneBranches: () => loneBranches(api, repository),

    /** Ends the open holds of a head that its landing verified; see `endHolds`. */
    endHolds: (values) => endHolds({ api, repository, mainHead: branches.mainHead, ...values }),

    /** Whether the own run of pull request `number` at `head` verified it on `main` as a landing would. */
    async passedAsLanding({ number, head, main }) {
      const run = await newestOfRuns(
        api,
        repository,
        await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head),
      );
      return passedAsLanding({ api, repository, number, run, main });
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

    /** The newest Code quality run of the pull request head `head`, or null; see `newestOfRuns`. */
    newestRun: async (head) =>
      newestOfRuns(api, repository, await headRuns(api, repository, CODE_QUALITY_WORKFLOW, head)),

    /** The newest check of the landing at `head`, or null; see `newestOfRuns`. */
    newestCheck: async (head) =>
      newestOfRuns(api, repository, await landingChecks(api, repository, head)),

    /** The check `runId` of a landing; see `newestOfRuns`. */
    checkRun: async (runId) =>
      newestOfRuns(api, repository, [await api(at(`actions/runs/${runId}`))]),

    /** Starts the check of a landing; see `startLandingCheck`. */
    startCheck: (landing) => startLandingCheck({ api, repository, ...landing }),

    /** The newest Code quality push runs of `main`. */
    mainRuns: () => mainRunsOf(api, repository),

    /** Starts the landing step, which moves the queue (ADR-1193). */
    startStep: () => post(`actions/workflows/${LANDING_WORKFLOW}/dispatches`, { ref: MAIN_BRANCH }),

    /** The newest runs of the landing step, newest first. */
    stepRuns: async () =>
      (
        await api(
          at(
            `actions/workflows/${LANDING_WORKFLOW}/runs?branch=${MAIN_BRANCH}&per_page=${STEP_RUNS_READ}`,
          ),
        )
      ).workflow_runs,

    /** Starts the ended run `runId` again; false when GitHub refuses it. */
    rerun: (runId) => rerunRun(api, repository, runId),

    /** The checks GitHub requires of pull request `number`, each with its state. */
    requiredChecks: (number) => requiredChecksOfPullRequest(api, repository, number),

    /** Opens the pull request of the landing on `branch`, and returns the commit it is on. */
    async open({ branch, title, body }) {
      const { head } = await post("pulls", { head: branch, base: MAIN_BRANCH, title, body });
      return head.sha;
    },

    comment: (number, body) => post(`issues/${number}/comments`, { body }),

    /**
     * Closes a landing, deletes its branch, and stops its checks, which decide nothing any more. One
     * of a single head has no pull request, so no `number`.
     */
    async close({ number, branch, head }) {
      if (number !== undefined)
        await api(at(`pulls/${number}`), { method: "PATCH", body: { state: "closed" } });
      await branches.deleteBranch(branch);
      await cancelRuns(api, repository, await landingChecks(api, repository, head));
    },

    /** Merges exactly `head` as `commit`. `refused` is GitHub's answer when it does not, or null. */
    async merge(number, head) {
      try {
        const { sha } = await api(at(`pulls/${number}/merge`), {
          method: "PUT",
          body: { sha: head, merge_method: "merge" },
        });
        return { refused: null, commit: sha };
      } catch (error) {
        if (!refusedCall(error)) throw error;
        return { refused: { status: error.status, cause: error.message } };
      }
    },
  };
}
