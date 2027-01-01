// What the time watch keeps from sweep to sweep (ADR-1224).
import { readSweepState } from "./ci-sweep-state.mjs";

const TIME_WATCH_CONTRACT = "lervo-ci-time-watch-v2";
/** The workflow that sweeps, and the artifact it leaves. */
export const TIME_WATCH_WORKFLOW = ".github/workflows/ci-time-watch.yml";
export const TIME_WATCH_ARTIFACT = "lervo-ci-time-watch";

/**
 * `runs`: the newest whole runs of `main` with each file's time. `suite`, `pace`, `jobLevels`: the
 * least each was since it was last named, as `fileLevels` is for each file, and `suiteFiles` the file
 * times of the suite's. `leftOut`: the whole runs that are in no comparison. `samples`: the newest
 * landings' job times. `slowJobs`: the jobs that are slow with their machines, with their runs in a
 * row. `jobsRead`: the runs whose jobs were read, each with when it began.
 * `findings`: what was named, numbered from 1, and `lastFinding` the last number given. `readAt`:
 * when a sweep last read file times and job times, or found no new jobs to read; a sweep that ended
 * did not have to read either.
 */
const EMPTY = Object.freeze({
  contract: TIME_WATCH_CONTRACT,
  sweptAt: null,
  readAt: { files: null, jobs: null },
  runs: [],
  suite: null,
  suiteFiles: {},
  pace: null,
  fileLevels: {},
  leftOut: [],
  samples: [],
  jobLevels: {},
  slowJobs: {},
  waiting: false,
  jobsRead: {},
  findings: [],
  lastFinding: 0,
  notes: [],
});

export const emptyTimeState = () => structuredClone(EMPTY);

/** The newest state a sweep on `main` left with the run that left it, or `null`. */
export const readTimeState = (asked) =>
  readSweepState({
    ...asked,
    artifact: TIME_WATCH_ARTIFACT,
    contract: TIME_WATCH_CONTRACT,
    contractCode: "ci_time_watch_contract",
  });
