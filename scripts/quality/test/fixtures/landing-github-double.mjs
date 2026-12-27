// The GitHub port of a landing (lib/landing-github.mjs) as a small repository in memory: branches
// hold heads, a landing's run judges what its branch holds, and a merge marks each held pull request
// merged, as GitHub does.
import { LANDING_BRANCH_PREFIX, parseRequest } from "../../lib/landing-queue.mjs";

/**
 * `fails(heads)` judges a landing that holds `heads`; `conflicts` lists pairs that do not merge, with
 * `main` as one side where a head conflicts with it. `held` refuses the next merges, one each.
 */
export function landingGitHubDouble({ fails = () => false, conflicts = [], held = 0 } = {}) {
  const pullRequests = new Map();
  const branches = new Map();
  const statuses = new Map();
  const runs = [];
  const main = [];
  const state = { pullRequests, branches, statuses, runs, main, held };
  const clash = (left, right) =>
    conflicts.some((pair) => pair.includes(left) && pair.includes(right));
  const isLanding = ({ branch }) => branch.startsWith(LANDING_BRANCH_PREFIX);
  const mark = (number, values) => Object.assign(pullRequests.get(number), values);
  /** The verdict a run gives the landing on `branch`, once `finishRuns` lets it end. */
  const open = () => [...pullRequests.values()].filter((entry) => entry.state === "open");

  const github = {
    async pullRequest(number) {
      const entry = pullRequests.get(number);
      return {
        ...entry,
        head: { sha: entry.head },
        base: { ref: "main" },
        merged: entry.merged === true,
      };
    },
    async queue() {
      const asked = open()
        .filter((entry) => !isLanding(entry))
        .map((entry) => ({ ...entry, request: parseRequest(statuses.get(entry.head)) }))
        .filter(({ request }) => request)
        .map(({ request, ...entry }) => ({ ...entry, ...request }));
      return { requests: asked, landings: open().filter(isLanding) };
    },
    async passed(head) {
      return [...pullRequests.values()].some((entry) => entry.head === head && entry.passed);
    },
    async landingStatus(head) {
      return statuses.get(head) ?? null;
    },
    async writeStatus(head, status, description) {
      statuses.set(head, { state: status, description });
    },
    async newestRun(head) {
      return runs.findLast((run) => run.head === head) ?? null;
    },
    async mainHead() {
      return `main-${main.length}`;
    },
    async createBranch(branch) {
      branches.set(branch, [...main]);
    },
    async deleteBranch(branch) {
      branches.delete(branch);
    },
    async join(branch, head) {
      const holds = branches.get(branch);
      if (holds.includes(head)) return "contained";
      if (clash(head, "main") || holds.some((other) => clash(other, head))) return "conflicts";
      holds.push(head);
      return "joined";
    },
    async open({ branch, title, body }) {
      const number = 1000 + pullRequests.size;
      const head = `head-of-${branch}`;
      pullRequests.set(number, {
        number,
        branch,
        title,
        body,
        head,
        state: "open",
        mergeState: "BLOCKED",
      });
      runs.push({ head, status: "in_progress", conclusion: null, html_url: `run/${number}` });
    },
    async close(number, branch) {
      mark(number, { state: "closed" });
      branches.delete(branch);
    },
    async merge(number) {
      if (state.held > 0) {
        state.held -= 1;
        return false;
      }
      const { branch } = pullRequests.get(number);
      main.splice(0, main.length, ...branches.get(branch));
      mark(number, { state: "closed", merged: true });
      for (const entry of open())
        if (main.includes(entry.head)) mark(entry.number, { state: "closed", merged: true });
      return true;
    },
  };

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
        draft: false,
        passed: true,
        ...extra,
      });
    },
    /** Lets every landing's run end with its verdict. */
    finishRuns() {
      for (const run of runs.filter(({ status }) => status !== "completed")) {
        const entry = [...pullRequests.values()].find(({ head }) => head === run.head);
        const failed = fails(branches.get(entry.branch) ?? []);
        Object.assign(run, { status: "completed", conclusion: failed ? "failure" : "success" });
        mark(entry.number, { mergeState: failed ? "BLOCKED" : "CLEAN" });
      }
    },
    landings: () => open().filter(isLanding),
  };
}
