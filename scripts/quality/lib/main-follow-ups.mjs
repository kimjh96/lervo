// Starts what GitHub does not start after a merge made with the Actions token (ADR-1192): the
// workflows of a push to `main`, and those that follow the end of its check. This is the one list of
// both. Nothing here remembers a call: each one reads which runs exist and starts only the missing
// ones, so a run that was cut off is continued by the next.
import { allPages } from "./ci-github-rest.mjs";
import { isMainCheck } from "./ci-main-check.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { CANCELLED_RUN } from "./landing-verdict.mjs";

/** The login of the token that a workflow run acts with. */
export const ACTIONS_LOGIN = "github-actions[bot]";
/** How the hold's run is named; the sweeps of the same workflow run on the same commit. */
export const HOLD_TITLE = "Hold what a newer main can break, moved from ";
/** How the run is named that tags the release `main` holds, unlike one pinned to a pull request. */
export const MERGED_ADE_RELEASE_TITLE = "ADE release of main";

/**
 * What a push to `main` starts. `title` tells its run from others of the workflow on the same commit.
 */
export const AFTER_MERGE = [
  { workflow: CODE_QUALITY_WORKFLOW, inputs: (before) => ({ base_sha: before }) },
  { workflow: "commit-convention.yml", inputs: (before) => ({ before }) },
  {
    workflow: "code-quality-main-moved.yml",
    inputs: (before) => ({ before }),
    title: HOLD_TITLE,
  },
  { workflow: "event-channel-windows.yml", inputs: () => ({}) },
  {
    workflow: "ade-release.yml",
    inputs: () => ({}),
    title: MERGED_ADE_RELEASE_TITLE,
  },
];

/** What the end of a check of `main` starts, and for which conclusions it has something to do. */
export const AFTER_CHECK = [
  { workflow: "main-guard.yml", follows: () => true },
  { workflow: "release-preparation.yml", follows: (conclusion) => conclusion !== CANCELLED_RUN },
  { workflow: "ade-release-preparation.yml", follows: (conclusion) => conclusion === "success" },
];

/** How the name of a run ends that follows `attempt` of the check `id`. */
export const followsTitle = ({ id, run_attempt: attempt }) => ` after run ${id} attempt ${attempt}`;

/**
 * How far back a merge or a check is looked at. Every step reads all runs since then, so what is missing
 * is missing for certain, and the time bounds that reading however long `main` stays quiet. The step's
 * timer runs many times within it.
 */
const LOOKS_BACK_MS = 6 * 60 * 60_000;
/** A run appears in GitHub's list some seconds after its dispatch. */
const LISTING_PAUSE_MS = 3_000;
const LISTING_READS_LIMIT = 20;
const FOLDER_GLOB = "/**";
/** Why the step ends: the code, what happened to `{workflow}`, and what helps. */
const FAILURES = {
  pathsUnread:
    'main_follow_up_paths_unread: the path filter of a push in {workflow} cannot be read. Write it as a plain list under "paths:".',
  unlisted:
    "main_follow_up_unlisted: GitHub took the start of {workflow} but does not list its run. The next step looks again and starts it if it is missing.",
};
const failure = (reason, workflow) => new Error(FAILURES[reason].replace("{workflow}", workflow));
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

const touches = (paths, changed) =>
  paths.some((pattern) =>
    pattern.endsWith(FOLDER_GLOB)
      ? changed.some((path) => path.startsWith(pattern.slice(0, -FOLDER_GLOB.length + 1)))
      : changed.includes(pattern),
  );

/**
 * The path filter that a workflow file gives its push, or null when it has none. A dispatch does not
 * apply it. The step installs no YAML reader, so a filter that is not a plain list is an error.
 */
export function pushPathsOf(workflow, text) {
  const [, push = ""] = /^ {2}push:\n((?: {4}.*\n)*)/mu.exec(text) ?? [];
  if (!/^ {4}paths/mu.test(push)) return null;
  const [, list] = /^ {4}paths:\n((?: {6}- .+\n)+)/mu.exec(push) ?? [];
  if (!list) throw failure("pathsUnread", workflow);
  return list
    .trimEnd()
    .split("\n")
    .map((line) => line.replace(/^ {6}- /u, "").replaceAll('"', ""));
}

/**
 * Starts what is missing after the newest merge of `main` and after its checks that ended, none
 * older than `LOOKS_BACK_MS`. Returns
 * the names of the workflows it started. `changedPaths(before, after)` and
 * `workflowText(name)` read the checkout of `main`.
 */
export async function startMainFollowUps({
  api,
  repository,
  changedPaths,
  workflowText,
  log,
  sleep = defaultSleep,
  now = Date.now,
}) {
  const since = new Date(now() - LOOKS_BACK_MS);
  const madeSince = `created=${encodeURIComponent(`>=${since.toISOString()}`)}`;
  /** Every run of `workflow` that `query` asks for and that was made within the time looked at. */
  const runsOf = (workflow, query) =>
    allPages(
      api,
      `repos/${repository}/actions/workflows/${workflow}/runs?${query}&${madeSince}`,
      ({ workflow_runs: runs }) => runs,
    );

  /**
   * Starts `workflow` unless `isIt` knows one of its `runs`, which `query` lists, and waits until
   * the new one is listed too.
   */
  async function startMissing({ workflow, inputs, query, runs, isIt }) {
    if (runs.some(isIt)) return [];
    const listed = async () => (await runsOf(workflow, query)).some(isIt);
    await api(`repos/${repository}/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      body: { ref: MAIN_BRANCH, inputs },
    });
    log(`main_follow_up_started ${workflow} ${JSON.stringify(inputs)}`);
    // The next step reads the same list, and would start the run a second time.
    for (let reads = 1; !(await listed()); reads += 1) {
      if (reads >= LISTING_READS_LIMIT) throw failure("unlisted", workflow);
      await sleep(LISTING_PAUSE_MS);
    }
    return [workflow];
  }

  /** Whether the Actions token merged `commit`; GitHub starts the push runs of every other merge. */
  async function mergedByActions(commit) {
    const pulls = await api(`repos/${repository}/commits/${commit}/pulls`);
    const merged = pulls.find(({ merge_commit_sha: sha }) => sha === commit);
    if (!merged) return false;
    const { merged_by: by } = await api(`repos/${repository}/pulls/${merged.number}`);
    return by?.login === ACTIONS_LOGIN;
  }

  async function afterMerge() {
    const { sha: head, parents, commit } = await api(`repos/${repository}/commits/${MAIN_BRANCH}`);
    if (Date.parse(commit.committer.date) < since.getTime()) return [];
    if (!(await mergedByActions(head))) return [];
    const before = parents[0].sha;
    const changed = changedPaths(before, head);
    const started = [];
    for (const { workflow, inputs, title = "" } of AFTER_MERGE) {
      const paths = pushPathsOf(workflow, workflowText(workflow));
      if (paths && !touches(paths, changed)) continue;
      const query = `head_sha=${head}`;
      started.push(
        ...(await startMissing({
          workflow,
          inputs: inputs(before),
          query,
          runs: await runsOf(workflow, query),
          isIt: (run) => isMainCheck(run) && run.display_title.startsWith(title),
        })),
      );
    }
    return started;
  }

  async function afterChecks() {
    const checks = await runsOf(
      CODE_QUALITY_WORKFLOW,
      `branch=${MAIN_BRANCH}&event=workflow_dispatch&status=completed`,
    );
    // The end of a check that a person started starts these by itself.
    const own = checks.filter(({ actor }) => actor?.login === ACTIONS_LOGIN);
    const started = [];
    for (const { workflow, follows } of AFTER_CHECK) {
      const followed = own.filter(({ conclusion }) => follows(conclusion));
      if (followed.length === 0) continue;
      const query = `branch=${MAIN_BRANCH}`;
      // One read answers for every check, because each step spends calls the releases need (ADR-0718).
      const runs = await runsOf(workflow, query);
      for (const check of followed.toReversed())
        started.push(
          ...(await startMissing({
            workflow,
            inputs: { run_id: String(check.id), run_attempt: String(check.run_attempt) },
            query,
            runs,
            isIt: ({ display_title: title }) => title.endsWith(followsTitle(check)),
          })),
        );
    }
    return started;
  }

  return [...(await afterMerge()), ...(await afterChecks())];
}
