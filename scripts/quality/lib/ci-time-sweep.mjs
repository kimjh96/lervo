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
  NEWEST_RUNS,
  NEW_FILE_RUNS,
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

/** The whole runs that no sweep has read, oldest first, each judged as it comes. */
async function readWholeRuns({ state, wholeRuns, readWholeRun, mayAsk, git, notes }) {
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
    found.push(...judgeFiles({ state, inputs: run.inputs, git }), ...judgeSuite({ state, git }));
  }
  return found;
}

function judgeFiles({ state, inputs, git }) {
  const { slowed, held } = slowedFiles(state.runs, state.held);
  state.held = held;
  const named = (kind, files, { from, to }) => {
    if (files.length === 0) return [];
    const merged = mergedBetween(git, from.revision, to.revision);
    return files.map(({ file, ...times }) => ({
      kind,
      subject: file,
      ...times,
      from: from.revision,
      to: to.revision,
      causes: causesOfFile(merged, file, inputs(file)),
    }));
  };
  const back = (count) => state.runs.at(-count);
  return [
    // All of the newest runs are slower, so the change came right before the first of them.
    ...named("slowed_file", slowed, { from: back(NEWEST_RUNS + 1), to: back(NEWEST_RUNS) }),
    ...named("slow_new_file", slowNewFiles(state.runs), {
      from: back(NEW_FILE_RUNS + 1),
      to: back(NEW_FILE_RUNS),
    }),
  ];
}

function judgeSuite({ state, git }) {
  const found = [];
  const step = (kind, { before, after }, causes) => ({
    kind,
    subject: null,
    from: before.revision,
    to: after.revision,
    ...causes(mergedBetween(git, before.revision, after.revision)),
  });
  const suite = suiteStep(state.runs, state.suite);
  if (suite.step !== null) {
    const { before, after } = suite.step;
    found.push({
      ...step("suite", suite.step, (merged) =>
        causesOfSuite(merged, state.suiteFiles, usualTimes(state.runs)),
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
      ...step("pace", pace.step, (merged) => ({ causes: causesOfPace(merged) })),
      ratio: pace.step.after.value / pace.step.before.value,
    });
  return found;
}

/** The ended runs whose jobs no sweep has read, oldest first, each judged as it comes. */
async function readJobTimes({ state, endedRuns, readJobs, mayAsk, git, now, notes }) {
  const found = [];
  const next = { ...state.jobsRead };
  for (const run of endedRuns.toSorted((left, right) => left.id - right.id)) {
    if (next[run.id] !== undefined) continue;
    if (!(await mayAsk())) {
      notes.push("github_budget_spent: the next sweep reads the other runs' jobs.");
      break;
    }
    next[run.id] = run.created_at;
    const sample = jobSample(run, await readJobs(run.id));
    // Every job took a stored result, so the run says nothing of their times.
    if (sample === null) continue;
    if (!git.fetched(sample.revision)) {
      notes.push(`ci_time_commit_gone: GitHub no longer has the commit of run ${run.id}.`);
      continue;
    }
    state.samples = addSample(state.samples, sample);
    const { levels, steps } = jobSteps(state.samples, state.jobLevels);
    state.jobLevels = levels;
    for (const { family, from, to, ...times } of steps)
      found.push({
        kind: "slower_job",
        subject: family,
        ...times,
        from,
        to,
        causes: causesOfJob(mergedBetween(git.ask, from, to), family),
      });
    const wait = runnerWait(state.samples, state.waiting);
    state.waiting = wait.waiting;
    if (wait.began)
      found.push({ kind: "runner_wait", subject: null, afterMs: wait.waitMs, causes: [] });
  }
  const oldest = now - 2 * JOBS_WINDOW_MS;
  state.jobsRead = Object.fromEntries(
    Object.entries(next).filter(([, began]) => Date.parse(began) >= oldest),
  );
  return found;
}

/**
 * The next state, with what grew numbered on. `last` is `null` for the first sweep. `git` is `{ ask, fetched }`: Git itself, and whether
 * it has a commit, fetched by its name when it had not.
 */
export async function sweepTimes({ last, now, git, ...ports }) {
  const state = last === null ? emptyTimeState() : structuredClone(last);
  const notes =
    last === null
      ? ["ci_time_watch_started: no earlier sweep left a state, so it starts here."]
      : [];
  const found = [
    ...(await readWholeRuns({ ...ports, state, git: git.ask, notes })),
    ...(await readJobTimes({ ...ports, state, git, now, notes })),
  ];
  const at = new Date(now).toISOString();
  const first = state.lastFinding + 1;
  const added = found.map((finding, index) => ({ id: first + index, at, ...finding }));
  state.lastFinding = first + added.length - 1;
  state.findings = [...state.findings, ...added].filter(
    (finding) => Date.parse(finding.at) >= now - FINDING_DAYS * DAY_MS,
  );
  return { ...state, sweptAt: at, notes };
}
