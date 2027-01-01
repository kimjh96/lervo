import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { awaitFindings } from "../lib/ci-time-await.mjs";
import { TIME_WATCH_ARTIFACT, TIME_WATCH_WORKFLOW } from "../lib/ci-time-state.mjs";

const HOUR_MS = 3_600_000;
const finding = (id) => ({
  id,
  at: "2027-01-01T00:00:00.000Z",
  kind: "runner_wait",
  afterMs: 360_000,
  causes: [],
});

/** When each wait begins, so that no hour of it is the clock's own zero. */
const BEGAN_MS = Date.parse("2027-01-01T00:00:00.000Z");
/** Waits by a clock of its own. `read(hour)` is what GitHub answers then. */
function wait({ read, after = 0, hours = 22 }) {
  let time = 0;
  return awaitFindings({
    read: async () => read(time / HOUR_MS),
    after,
    hours,
    now: () => BEGAN_MS + time,
    sleep: async (ms) => {
      time += ms;
    },
  }).then((answer) => ({ ...answer, hour: time / HOUR_MS }));
}
const clock = (hour) => (hour === null ? null : new Date(BEGAN_MS + hour * HOUR_MS).toISOString());
const swept = (hour, findings = [], { files = hour, jobs = hour, notes = [] } = {}) => ({
  sweptAt: clock(hour),
  readAt: { files: clock(files), jobs: clock(jobs) },
  notes,
  findings,
  lastFinding: findings.at(-1)?.id ?? 0,
});

describe("waiting for the time watch (ADR-1224)", () => {
  it("ends with what is new, and says how to go on", async () => {
    const answer = await wait({
      read: (hour) => swept(hour, hour < 5 ? [finding(3)] : [finding(3), finding(4)]),
      after: 3,
    });
    expect(answer).toMatchObject({ exit: 0, hour: 5 });
    expect(answer.text).toContain("### 4. ci_time_runner_wait");
    expect(answer.text).not.toContain("### 3.");
    expect(answer.text).toContain("--after 4");
  });

  it("ends apart when the hours passed and when the watch itself is silent", async () => {
    const calm = await wait({ read: (hour) => swept(hour), after: 6 });
    expect(calm).toMatchObject({ exit: 3, hour: 22 });
    expect(calm.text).toBe(
      "Nothing new grew after finding 6; file times of the whole runs of main were last read 2027-01-01T22:00:00.000Z; job times of landings and main were last read 2027-01-01T22:00:00.000Z. Wait again with --after 6.",
    );
    const silent = await wait({ read: () => swept(2) });
    expect(silent).toMatchObject({ exit: 2, hour: 15 });
    expect(silent.text).toContain(
      "ci_time_watch_silent: job times of landings and main were last read 2027-01-01T02:00:00.000Z, so",
    );
    expect(silent.text).not.toContain("file times");
    expect(silent.text).toContain(`Open the runs of ${TIME_WATCH_WORKFLOW}.`);
    expect(await wait({ read: () => null })).toMatchObject({ exit: 2, hour: 13 });
  });

  it("does not take a sweep that read nothing for one in which nothing grew", async () => {
    const notes = ["ci_time_ledgers_missing: run 5 left no complete set of file times."];
    const never = await wait({ read: (hour) => swept(hour, [], { files: null, notes }) });
    expect(never).toMatchObject({ exit: 2, hour: 22 });
    expect(never.text).toContain(
      "ci_time_watch_silent: no file times of the whole runs of main were read since 2027-01-01T00:00:00.000Z",
    );
    expect(never.text).toContain(`\n- ${notes[0]}`);
    // Read before the wait began, and not for a day, a daily run, and a sweep since.
    const old = await wait({ read: (hour) => swept(hour, [], { files: -12 }) });
    expect(old).toMatchObject({ exit: 2, hour: 20 });
    const calm = await wait({ read: (hour) => swept(hour, [], { files: -9, notes }) });
    expect(calm).toMatchObject({ exit: 3, hour: 22 });
    expect(calm.text).toContain(`\n- ${notes[0]}`);
  });

  it("goes on past a failure, and names one that stays", async () => {
    const failing = (until) => (hour) => {
      if (hour < until) throw new Error("HTTP 502");
      return swept(hour, [finding(1)]);
    };
    expect(await wait({ read: failing(3) })).toMatchObject({ exit: 0, hour: 3 });
    const lost = await wait({ read: failing(Infinity) });
    expect(lost).toMatchObject({ exit: 2 });
    expect(lost.text).toContain("HTTP 502");
    // A short wait that read nothing knows nothing, so it does not say that nothing grew.
    const short = await wait({ read: failing(Infinity), hours: 2 });
    expect(short).toMatchObject({ exit: 2, hour: 2 });
    expect(short.text).toContain(
      "no job times of landings and main were read since 2027-01-01T00:00:00.000Z",
    );
  });
});

describe("the sweep's workflow", () => {
  it("only reads, runs from main one at a time, and keeps its state for the next", async () => {
    const path = resolve(import.meta.dirname, "../../..", TIME_WATCH_WORKFLOW);
    const { on, permissions, concurrency, jobs } = parse(await readFile(path, "utf8"));
    expect(Object.keys(on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(permissions).toEqual({ contents: "read", actions: "read" });
    expect(concurrency["cancel-in-progress"]).toBe(false);
    expect(Object.keys(jobs)).toEqual(["sweep"]);
    expect(jobs.sweep.if).toBe("github.ref == 'refs/heads/main'");
    for (const { uses } of jobs.sweep.steps)
      if (uses !== undefined) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
    expect(jobs.sweep.steps.at(-1).with).toMatchObject({
      name: TIME_WATCH_ARTIFACT,
      "retention-days": 90,
      "if-no-files-found": "error",
    });
  });
});
