// One sweep of the time watch (ADR-1224): what the runs since the last one add, and what grew with
// them. It reads through the ports it is given, and answers the next state.
import {
  causesOfFile,
  causesOfJob,
  causesOfPace,
  causesOfSuite,
  mergedBetween,
} from "./ci-time-causes.mjs";
import { addSample, jobSample, jobSteps, runnerWait } from "./ci-time-jobs.mjs";
import {
  addRun,
  paceStep,
  slowNewFiles,
  slowedFiles,
  suiteStep,
  usualTimes,
} from "./ci-time-rules.mjs";
import { emptyTimeState } from "./ci-time-state.mjs";

/** How long a finding stays in the state, for whoever asks late. */
const FINDING_DAYS = 30;
const DAY_MS = 86_400_000;
/** How far back each sweep lists runs: a run that was still going at the last one is found. */
export const JOBS_WINDOW_MS = 2 * DAY_MS;

/**
 * Notes each whole run that is in no comparison though a newer one is, once. Runs end in another
 * order than they begin in, and a run without its times is tried again until a newer one was read.
 */
function noteLeftOut({ state, wholeRuns, notes }) {
  const kept = state.runs.map(({ id }) => id);
  const between = ({ id }) => id > kept[0] && id < kept.at(-1) && !kept.includes(id);
  const leftOut = wholeRuns.filter(between).map(({ id }) => id);
  for (const id of leftOut.filter((one) => !state.leftOut.includes(one)))
    notes.push(
      `ci_time_run_left_out: run ${id} is in no comparison, because a newer one was read first.`,
    );
  state.leftOut = leftOut;
}

/** The whole runs that no sweep has read, oldest first, each judged as it comes. */
async function readWholeRuns({ state, wholeRuns, readWholeRun, mayAsk, merged, at, notes }) {
  const found = [];
  const last = state.runs.at(-1)?.id ?? 0;
  for (const { id } of wholeRuns.toSorted((left, right) => left.id - right.id)) {
    if (id <= last) continue;
    if (!(await mayAsk())) {
      notes.push("github_budget_spent: the next sweep reads the other whole runs.");
      break;
    }
    const run = await readWholeRun(id);
    if (run === null) {
      notes.push(`ci_time_ledgers_missing: run ${id} left no complete set of file times.`);
      continue;
    }
    state.runs = addRun(state.runs, { ...run, id });
    state.readAt.files = at;
    found.push(
      ...judgeFiles({ state, inputs: run.inputs, merged }),
      ...judgeSuite({ state, merged }),
    );
  }
  noteLeftOut({ state, wholeRuns, notes });
  return found;
}

function judgeFiles({ state, inputs, merged }) {
  const { slowed, levels } = slowedFiles(state.runs, state.fileLevels);
  const { added, levels: next } = slowNewFiles(state.runs, levels);
  state.fileLevels = next;
  const named = (kind, { file, from, to, ...times }) => ({
    kind,
    subject: file,
    ...times,
    from,
    to,
    causes: causesOfFile(merged(from, to), file, inputs(file)),
  });
  return [
    ...slowed.map((one) => named("slowed_file", one)),
    ...added.map((one) => named("slow_new_file", one)),
  ];
}

function judgeSuite({ state, merged }) {
  const found = [];
  const step = (kind, { before, after }, causes) => ({
    kind,
    subject: null,
    from: before.revision,
    to: after.revision,
    ...causes(merged(before.revision, after.revision)),
  });
  const suite = suiteStep(state.runs, state.suite);
  if (suite.step !== null) {
    const { before, after } = suite.step;
    found.push({
      ...step("suite", suite.step, (between) =>
        causesOfSuite(between, state.suiteFiles, usualTimes(state.runs)),
      ),
      beforeMs: before.value,
      afterMs: after.value,
    });
  }
  if (suite.level?.revision !== state.suite?.revision) state.suiteFiles = usualTimes(state.runs);
  state.suite = suite.level;

  const pace = paceStep(state.runs, state.pace);
  state.pace = pace.level;
  if (pace.step !== null)
    found.push({
      ...step("pace", pace.step, (between) => ({ causes: causesOfPace(between) })),
      ratio: pace.step.after.value / pace.step.before.value,
    });
  return found;
}

/** The ended runs whose jobs no sweep has read, oldest first, each judged as it comes. */
async function readJobTimes(input) {
  const { state, endedRuns, readJobs, mayAsk, fetched, merged, now, at, notes } = input;
  const found = [];
  const next = { ...state.jobsRead };
  const unread = endedRuns.filter(({ id }) => next[id] === undefined);
  if (unread.length === 0) state.readAt.jobs = at;
  for (const run of unread.toSorted((left, right) => left.id - right.id)) {
    if (!(await mayAsk())) {
      notes.push("github_budget_spent: the next sweep reads the other runs' jobs.");
      break;
    }
    next[run.id] = run.created_at;
    const sample = jobSample(run, await readJobs(run.id));
    if (sample !== null && !fetched(sample.revision)) {
      notes.push(`ci_time_commit_gone: GitHub no longer has the commit of run ${run.id}.`);
      continue;
    }
    state.readAt.jobs = at;
    // Every job took a stored result, so the run says nothing of their times.
    if (sample === null) continue;
    state.samples = addSample(state.samples, sample);
    const judged = jobSteps(state.samples, state.jobLevels, state.slowJobs);
    state.jobLevels = judged.levels;
    state.slowJobs = judged.slow;
    for (const { family, from, to, ...times } of judged.steps)
      found.push({
        kind: "slower_job",
        subject: family,
        ...times,
        from,
        to,
        causes: causesOfJob(merged(from, to), family),
      });
    for (const { family, ...times } of judged.lasting)
      found.push({ kind: "slow_machine", subject: family, ...times, causes: [] });
    const wait = runnerWait(state.samples, state.waiting);
    state.waiting = wait.waiting;
    if (wait.began)
      found.push({ kind: "runner_wait", subject: null, afterMs: wait.waitMs, causes: [] });
  }
  for (const [family, { ratio, runs }] of Object.entries(state.slowJobs))
    notes.push(
      `ci_time_slow_machine: ${family} has taken longer in ${runs} runs in a row, and its other steps take ${ratio.toFixed(2)} times as long too. That is the machine or something all of them share, so no pull request is named.`,
    );
  const oldest = now - 2 * JOBS_WINDOW_MS;
  state.jobsRead = Object.fromEntries(
    Object.entries(next).filter(([, began]) => Date.parse(began) >= oldest),
  );
  return found;
}

/**
 * The next state, with what grew numbered on. `last` is `null` for the first sweep. `git` is
 * `{ ask, owner, fetched }`: Git itself, whose repository it is on GitHub, and whether it has a
 * commit, fetched by its name when it had not.
 */
export async function sweepTimes({ last, now, git, ...ports }) {
  const state = last === null ? emptyTimeState() : structuredClone(last);
  const notes =
    last === null
      ? ["ci_time_watch_started: no earlier sweep left a state, so it starts here."]
      : [];
  const at = new Date(now).toISOString();
  const merged = (from, to) => mergedBetween(git, from, to);
  const found = [
    ...(await readWholeRuns({ ...ports, state, merged, at, notes })),
    ...(await readJobTimes({ ...ports, state, merged, fetched: git.fetched, now, at, notes })),
  ];
  const first = state.lastFinding + 1;
  const added = found.map((finding, index) => ({ id: first + index, at, ...finding }));
  state.lastFinding = first + added.length - 1;
  state.findings = [...state.findings, ...added].filter(
    (finding) => Date.parse(finding.at) >= now - FINDING_DAYS * DAY_MS,
  );
  return { ...state, sweptAt: at, notes };
}
