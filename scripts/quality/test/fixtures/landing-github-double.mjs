// The GitHub port of a landing (lib/landing-github.mjs) as a small repository in memory: branches
// hold heads, a landing's run judges what its branch holds, and a merge marks each held pull request
// merged, as GitHub does.
import { GitHubCallError } from "../../lib/ci-github-rest.mjs";
import { REQUIRED_CHECK } from "../../lib/ci-main-moved.mjs";
import { landingMembers } from "../../lib/landing-pull-request.mjs";
import { LANDING_BRANCH_PREFIX, LONE_BRANCH_PREFIX } from "../../lib/landing-queue.mjs";
import { CHECK_STATE } from "../../lib/landing-verdict.mjs";

const OTHER_CHECK = "GitGuardian Security Checks";
// A cancelled run leaves its required check failed, as 51 of 60 real ones did on 2026-12-27; none left
// it cancelled.
const CODE_QUALITY_STATE = {
  success: CHECK_STATE.passed,
  failure: CHECK_STATE.failed,
  cancelled: CHECK_STATE.failed,
};

/** A reader of approvals that finds every head approved in `records`. */
export const approvedIn =
  (...records) =>
  () => ({ approved: true, records, unknown: [] });

/** The newest landing status of each head, and every one written before, newest first. */
class StatusSlots extends Map {
  written = [];
  set(head, status) {
    this.written.unshift({ head, ...status });
    return super.set(head, status);
  }
}

/**
 * `fails(heads)` judges a landing that holds `heads`; `conflicts` lists pairs that do not merge, with
 * `main` as one side where a head conflicts with it. `held` refuses the next merges, one each, and
 * `forbids(heads)` every merge of a landing that holds such `heads`.
 * `leaks(heads)` fails the other required check, `starts` says whether GitHub starts runs at all,
 * `reruns` whether it starts one again, and `refuses` lists heads its merges API answers with 404.
 * `rewrites(head, main)` says that joining `head` to a `main` of such heads needs workflow text that is
 * on no branch. Only a login may write it, which here means on a branch that is not a landing's.
 * `changes` lists heads whose merge GitHub does not keep as Git made it.
 * `state.mainRuns` are the push runs of `main`, oldest first: each ends at once, and `fails([])` says
 * that `main` is broken without any head. A test can change them.
 * `state.pushed` counts what reached `main` past the queue; a test adds to it.
 * `state.provenOut` says that every run left tests out on older passes.
 * `state.onHold` is an open hold on every landing: a pending check of the required name.
 * `state.tagged` are the heads that a release tag names.
 * `state.heldHeads` are the heads of pull requests with an open hold, which refuses their own merge, and
 * `documents` lists heads that change documentation alone; each of those passed on the first `main`.
 */
export function landingGitHubDouble({
  fails = () => false,
  leaks = () => false,
  conflicts = [],
  refuses = [],
  forbids = () => false,
  rewrites = () => false,
  changes = [],
  documents = [],
  held = 0,
  starts = true,
  reruns = true,
  now = Date.now,
} = {}) {
  const pullRequests = new Map();
  const branches = new Map();
  const statuses = new StatusSlots();
  const urgencies = new Map();
  const runs = [];
  const main = [];
  const mainRuns = [];
  const comments = [];
  const state = {
    ...{ pullRequests, branches, statuses, runs, main, mainRuns, comments, held },
    onHold: false,
    provenOut: false,
    heldHeads: new Set(),
    tagged: new Set(),
    pushed: 0,
    stepStarts: 0,
    stepRuns: [],
  };
  const verifyMain = (at) =>
    mainRuns.push({
      id: mainRuns.length + 1,
      status: "completed",
      conclusion: fails([...main]) ? "failure" : "success",
      created_at: at,
      updated_at: at,
    });
  verifyMain(new Date(0).toISOString());
  const clash = (left, right) =>
    conflicts.some((pair) => pair.includes(left) && pair.includes(right));
  const isLanding = ({ branch }) => branch.startsWith(LANDING_BRANCH_PREFIX);
  const isLone = (branch) => branch.startsWith(LONE_BRANCH_PREFIX);
  /** The commit of `main` each landing's branch was made on, and when. */
  const origins = new Map();
  /** A branch that joined nothing yet is still at the commit of `main` it was made on. */
  const tipOf = (branch) => {
    const origin = origins.get(branch);
    const joined = branches.get(branch)?.length > origin?.holds;
    return origin && branches.has(branch) && !joined ? origin.main : `tip-of-${branch}`;
  };
  const mainCommit = () => (main.length + 1_000 * state.pushed).toString(16).padStart(40, "0");
  const holdEnds = new Map();
  const firstMain = mainCommit();
  const reachMain = (heads) => {
    main.splice(0, main.length, ...heads);
    verifyMain(new Date(now()).toISOString());
    for (const entry of open())
      if (main.includes(entry.head)) mark(entry.number, { state: "closed", merged: true });
    return { refused: null, commit: `m${main.length}` };
  };
  const mark = (number, values) => Object.assign(pullRequests.get(number), values);
  /** The verdict a run gives the landing on `branch`, once `finishRuns` lets it end. */
  const open = () => [...pullRequests.values()].filter((entry) => entry.state === "open");

  const github = {
    async pullRequest(number) {
      const entry = pullRequests.get(number);
      return {
        ...entry,
        head: { sha: entry.head, ref: entry.branch },
        base: { ref: "main" },
        merged: entry.merged === true,
      };
    },
    async openPullRequests() {
      return open().map((entry) => ({
        ...entry,
        mergeState:
          state.heldHeads.has(entry.head) || (!isLanding(entry) && leaks([entry.head]))
            ? "BLOCKED"
            : entry.mergeState,
        fork: false,
        status: statuses.get(entry.head) ?? null,
        urgency: urgencies.get(entry.head) ?? null,
      }));
    },
    async loneBranches() {
      return [...branches.keys()].filter(isLone).map((branch) => {
        const head = tipOf(branch);
        const run = runs.findLast((entry) => entry.head === head);
        const quality = CODE_QUALITY_STATE[run?.conclusion];
        const { main: on, at } = origins.get(branch);
        return {
          ...{ branch, head, main: on, openedAt: at },
          joined: branches.get(branch).at(-1),
          checks: quality ? [{ name: REQUIRED_CHECK, state: quality, at }] : [],
        };
      });
    },
    async endHolds({ head, now: at }) {
      if (state.heldHeads.delete(head)) holdEnds.set(head, at);
      return holdEnds.get(head) ?? null;
    },
    async passedAsLanding({ head, main: on }) {
      return documents.includes(head) && on === firstMain;
    },
    async tip(head) {
      return [...pullRequests.values()].find((entry) => entry.head === head)?.tip ?? null;
    },
    async releaseTagged(head) {
      return state.tagged.has(head);
    },
    async passed(head) {
      return [...pullRequests.values()].some((entry) => entry.head === head && entry.passed);
    },
    async landingStatus(head) {
      return statuses.get(head) ?? null;
    },
    async *landingStatuses(head) {
      yield* statuses.written.filter((entry) => entry.head === head);
    },
    pullRequestUrl: (number) => `pull/${number}`,
    async comment(number, body) {
      comments.push({ number, body });
    },
    async writeStatus(head, status, description, targetUrl) {
      const createdAt = new Date(now()).toISOString();
      statuses.set(head, {
        state: status,
        description,
        createdAt,
        ...(targetUrl && { targetUrl }),
      });
    },
    async markUrgent(head, description) {
      urgencies.set(head, { state: "success", description });
    },
    async newestRun(head) {
      return runs.findLast((run) => run.head === head) ?? null;
    },
    async newestCheck(head) {
      return runs.findLast((run) => run.head === head) ?? null;
    },
    async leftProvenOut() {
      return state.provenOut;
    },
    async checkRun(runId) {
      return runs.find(({ id }) => id === runId);
    },
    async startStep() {
      state.stepStarts += 1;
    },
    async stepRuns() {
      return state.stepRuns;
    },
    async mainRuns() {
      return mainRuns.toReversed();
    },
    async requiredChecks(number) {
      const { head, branch } = pullRequests.get(number);
      const run = runs.findLast((entry) => entry.head === head);
      const at = new Date(0).toISOString();
      const leaked = leaks(branches.get(branch));
      const other = leaked ? CHECK_STATE.failed : CHECK_STATE.passed;
      const quality = CODE_QUALITY_STATE[run?.conclusion];
      return [
        { name: OTHER_CHECK, state: other, at },
        ...(quality ? [{ name: REQUIRED_CHECK, state: quality, at }] : []),
        ...(state.onHold ? [{ name: REQUIRED_CHECK, state: CHECK_STATE.pending, at }] : []),
      ];
    },
    async rerun(runId) {
      if (!reruns) return false;
      const run = runs.find(({ id }) => id === runId);
      Object.assign(run, {
        status: "queued",
        conclusion: null,
        run_attempt: run.run_attempt + 1,
        jobFailed: undefined,
        timedOutJob: undefined,
        updated_at: new Date(now()).toISOString(),
      });
      return true;
    },
    async mainHead() {
      return mainCommit();
    },
    async branchHead(branch) {
      return tipOf(branch);
    },
    async createBranch(branch) {
      if (branches.has(branch)) return false;
      branches.set(branch, [...main]);
      origins.set(branch, {
        main: mainCommit(),
        holds: main.length,
        at: new Date(now()).toISOString(),
      });
      return true;
    },
    async deleteBranch(branch) {
      branches.delete(branch);
      // GitHub closes a pull request whose branch is gone.
      for (const entry of open())
        if (entry.branch === branch) mark(entry.number, { state: "closed" });
    },
    async join(branch, head) {
      const holds = branches.get(branch);
      if (!holds) throw new GitHubCallError("branch_missing", 404);
      if (refuses.includes(head)) return { outcome: "refused", status: 404 };
      if (changes.includes(head)) return { outcome: "changed" };
      const written = [...branches].some(
        ([name, heads]) => !isLanding({ branch: name }) && heads.join() === [...holds, head].join(),
      );
      if (isLanding({ branch }) && rewrites(head, holds) && !written)
        return { outcome: "workflow_text" };
      if (holds.includes(head)) return { outcome: "contained" };
      if (clash(head, "main") || holds.some((other) => clash(other, head)))
        return { outcome: "conflicts" };
      holds.push(head);
      return { outcome: "joined" };
    },
    async firstConflict({ head, commits }) {
      const conflictsWith = (commit) =>
        commit === mainCommit()
          ? ["main", ...main].some((other) => clash(other, head))
          : clash(commit, head);
      return commits.find(conflictsWith) ?? null;
    },
    async open({ branch, title, body }) {
      const number = 1000 + pullRequests.size;
      const head = isLone(branch) ? tipOf(branch) : `head-of-${number}`;
      const openedAt = new Date(now()).toISOString();
      pullRequests.set(number, {
        number,
        branch,
        title,
        body,
        head,
        state: "open",
        mergeState:
          runs.some((run) => run.head === head && run.conclusion === "success") &&
          !leaks(branches.get(branch))
            ? "CLEAN"
            : "BLOCKED",
        created_at: openedAt,
      });
      return head;
    },
    async startCheck({ head }) {
      if (!starts) throw new GitHubCallError("dispatched_run_unlisted", 0);
      const id = 1000 + runs.length + pullRequests.size;
      runs.push({
        id,
        head,
        status: "in_progress",
        conclusion: null,
        run_attempt: 1,
        run_started_at: new Date(now()).toISOString(),
        created_at: new Date(now()).toISOString(),
        updated_at: new Date(now()).toISOString(),
        html_url: `run/${id}`,
      });
    },
    async close({ number, branch, head }) {
      if (number !== undefined) mark(number, { state: "closed" });
      branches.delete(branch);
      for (const run of runs.filter((entry) => entry.head === head && entry.status !== "completed"))
        Object.assign(run, {
          status: "completed",
          conclusion: "cancelled",
          updated_at: new Date(now()).toISOString(),
        });
    },
    async merge(number) {
      if (state.held > 0) {
        state.held -= 1;
        return { refused: { status: 405, cause: "HTTP 405" } };
      }
      const { branch, head } = pullRequests.get(number);
      const heads = isLanding({ branch }) ? branches.get(branch) : [...main, head];
      if (forbids(heads)) return { refused: { status: 403, cause: "HTTP 403" } };
      mark(number, { state: "closed", merged: true });
      return reachMain(heads);
    },
  };

  const lone = () =>
    [...branches.keys()].filter(
      (branch) => isLone(branch) && !open().some((entry) => entry.branch === branch),
    );

  return {
    github,
    state,
    /** An open pull request whose head passed, and that asks to land unless `review` is null. */
    add(number, extra = {}) {
      pullRequests.set(number, {
        number,
        branch: `noel/${number}`,
        title: `fix: ${number}`,
        head: `h${number}`,
        state: "open",
        mergeState: "CLEAN",
        draft: false,
        passed: true,
        ...extra,
      });
    },
    /** Lets every landing's run end with its verdict. */
    finishRuns() {
      for (const run of runs.filter(({ status }) => status !== "completed")) {
        const entry = [...pullRequests.values()].find(({ head }) => head === run.head);
        const branch =
          entry?.branch ?? [...branches.keys()].find((name) => tipOf(name) === run.head);
        const held = branches.get(branch) ?? [];
        Object.assign(run, {
          status: "completed",
          conclusion: fails(held) ? "failure" : "success",
          updated_at: new Date(now()).toISOString(),
        });
        const blocked = fails(held) || leaks(held);
        if (entry) mark(entry.number, { mergeState: blocked ? "BLOCKED" : "CLEAN" });
      }
    },
    /** The branches of the landings of one head, each with no pull request. */
    lone,
    /** The numbers of the heads that each open landing joins. */
    joined: () => [
      ...open()
        .filter(isLanding)
        .map(({ body }) => landingMembers(body).map(({ number }) => number)),
      ...lone().map((branch) => [
        [...pullRequests.values()].find(({ head }) => head === branches.get(branch).at(-1)).number,
      ]),
    ],
    landings: () => open().filter(isLanding),
  };
}
