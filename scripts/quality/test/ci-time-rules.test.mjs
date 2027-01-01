import { describe, expect, it } from "vitest";

import { addSample, jobSample, jobSteps, runnerWait } from "../lib/ci-time-jobs.mjs";
import {
  addRun,
  paceStep,
  quantile,
  slowNewFiles,
  slowedFiles,
  suiteStep,
  usualTimes,
} from "../lib/ci-time-rules.mjs";

const FILES = Array.from({ length: 60 }, (_, index) => `test/file-${index}.test.ts`);
/** Whole runs; `time(run, file)` is what a file took, 10 seconds when it answers nothing. */
function wholeRuns(count, time = () => undefined, files = () => FILES) {
  let runs = [];
  for (let id = 1; id <= count; id += 1)
    runs = addRun(runs, {
      id,
      revision: `c${id}`,
      at: new Date(id * 3_600_000).toISOString(),
      weights: new Map(files(id).map((file) => [file, time(id, file) ?? 10_000])),
    });
  return runs;
}
const [SLOW] = FILES;

describe("a test file that takes longer (ADR-1224)", () => {
  const slowFrom = (first, ms) =>
    wholeRuns(16, (id, file) => (file === SLOW && id >= first ? ms : undefined));

  it("is named once all of the newest four runs are slower, and not again", () => {
    expect(slowedFiles(slowFrom(14, 20_000)).slowed).toEqual([]);
    const { slowed, held } = slowedFiles(slowFrom(13, 20_000));
    expect(slowed).toEqual([{ file: SLOW, beforeMs: 10_000, afterMs: 20_000 }]);
    expect(slowedFiles(slowFrom(13, 20_000), held)).toEqual({ slowed: [], held: [SLOW] });
    expect(slowedFiles(wholeRuns(16), held)).toEqual({ slowed: [], held: [] });
  });

  it("has to take a third and four seconds more", () => {
    expect(slowedFiles(slowFrom(13, 12_900)).slowed).toEqual([]);
    expect(slowedFiles(slowFrom(13, 13_900)).slowed).toEqual([]);
    expect(slowedFiles(slowFrom(13, 14_000)).slowed).toHaveLength(1);
  });

  it("is not a slow machine: neither every file of a run nor one file of three runs", () => {
    expect(slowedFiles(wholeRuns(16, (id) => (id >= 13 ? 15_000 : undefined))).slowed).toEqual([]);
    const spikes = wholeRuns(16, (id, file) => (file === SLOW && id >= 14 ? 80_000 : undefined));
    expect(slowedFiles(spikes).slowed).toEqual([]);
  });

  it("stays held while it is still slower, though under the limit, and no other is held with it", () => {
    const slight = (id, file) => (id >= 13 && [SLOW, FILES[1]].includes(file) ? 12_000 : undefined);
    expect(slowedFiles(wholeRuns(16, slight), [SLOW])).toEqual({ slowed: [], held: [SLOW] });
  });

  it("is named again when it got well and slowed again", () => {
    const twice = wholeRuns(24, (id, file) =>
      file === SLOW && (id <= 4 || id >= 21) ? 20_000 : undefined,
    );
    const { slowed, held } = slowedFiles(twice, []);
    expect([slowed.map(({ file }) => file), held]).toEqual([[SLOW], [SLOW]]);
  });

  it("is compared with no more than twelve runs before, whatever order its times have", () => {
    const old = wholeRuns(30, (id, file) => (file === SLOW && id <= 14 ? 90_000 : undefined));
    expect(old).toHaveLength(16);
    const uneven = wholeRuns(16, (id, file) =>
      file === SLOW ? (id >= 13 ? 40_000 - id * 1_000 : 9_000 + ((id * 7) % 5) * 500) : undefined,
    );
    expect(slowedFiles(uneven).slowed).toEqual([{ file: SLOW, beforeMs: 10_000, afterMs: 25_500 }]);
  });

  it("needs all four new times and five before, since a file can be missing from a run", () => {
    const absent = (from, to) =>
      wholeRuns(
        16,
        (id, file) => (file === SLOW && id >= 13 ? 20_000 : undefined),
        (id) => (id >= from && id <= to ? FILES.filter((file) => file !== SLOW) : FILES),
      );
    expect(slowedFiles(absent(14, 14)).slowed).toEqual([]);
    expect(slowedFiles(absent(1, 8)).slowed).toEqual([]);
    expect(slowedFiles(absent(1, 7)).slowed).toHaveLength(1);
  });

  it("takes no pace from files shorter than a second", () => {
    const short = wholeRuns(6, (id, file) => (file === SLOW ? undefined : id === 6 ? 900 : 300));
    expect(short.at(-1).pace).toBe(1);
  });

  it("is unknown, and nothing is named, while too few runs were read", () => {
    const few = wholeRuns(8, (id, file) => (file === SLOW && id >= 5 ? 90_000 : undefined));
    expect(slowedFiles(few, ["kept"])).toEqual({ slowed: [], held: ["kept"] });
    expect(suiteStep(few)).toEqual({ level: null, step: null });
    expect(paceStep(few)).toEqual({ level: null, step: null });
  });
});

describe("a slow new test file", () => {
  const added = (times) =>
    wholeRuns(
      10,
      (id, file) => (file === "test/new.test.ts" ? times[id - 9] : undefined),
      (id) => (id >= 9 ? [...FILES, "test/new.test.ts"] : FILES),
    );
  it("is named when both of its first runs take thirty seconds", () => {
    expect(slowNewFiles(added([47_000, 40_000]))).toEqual([
      { file: "test/new.test.ts", afterMs: 40_000 },
    ]);
    expect(slowNewFiles(added([90_000, 29_000]))).toEqual([]);
    expect(slowNewFiles(wholeRuns(10))).toEqual([]);
    // In the watch's first runs every file is new.
    expect(slowNewFiles(wholeRuns(6, () => 40_000))).toEqual([]);
    const since = (first, last, count) =>
      wholeRuns(
        count,
        (_, file) => (file === "test/new.test.ts" ? 40_000 : undefined),
        (id) => (id >= first && id <= last ? [...FILES, "test/new.test.ts"] : FILES),
      );
    expect(slowNewFiles(since(5, 6, 6))).toEqual([]);
    expect(slowNewFiles(since(9, 9, 10))).toEqual([]);
  });
});

describe("the whole suite", () => {
  /** One more file of ten seconds each run: no file is slower, and the suite is. */
  const growing = (count) =>
    wholeRuns(count, undefined, (id) => [
      ...FILES,
      ...Array.from({ length: id }, (_, index) => `test/more-${index}.test.ts`),
    ]);

  it("is named at every tenth it grows, however slowly", () => {
    let level = null;
    const steps = [];
    for (let count = 1; count <= 30; count += 1) {
      const answer = suiteStep(growing(count), level);
      level = answer.level;
      if (answer.step !== null)
        steps.push([answer.step.before.value / 10_000, answer.step.after.value / 10_000]);
    }
    expect(steps).toEqual([
      [67.5, 74.5],
      [74.5, 82.5],
    ]);
    expect(Object.keys(usualTimes(growing(30)))).toHaveLength(90);
  });

  it("is compared with the least it was, also when it got shorter", () => {
    const level = { value: 900_000, revision: "c0", at: "2027-01-01T00:00:00.000Z" };
    const { level: next, step } = suiteStep(wholeRuns(16), level);
    expect([next.value, next.revision, step]).toEqual([600_000, "c16", null]);
  });

  it("takes as usual what three of four times stay under, in any order", () => {
    expect(quantile([9, 1, 5, 7], 0.75)).toBe(9);
    expect(quantile([1, 9, 7, 5, 3], 0.5)).toBe(5);
  });

  it("says apart that every file takes longer", () => {
    const slower = wholeRuns(16, (id) => (id >= 13 ? 12_000 : undefined));
    expect(suiteStep(slower).step).toBeNull();
    expect(paceStep(slower).step).toMatchObject({ before: { value: 1 }, after: { value: 1.2 } });
    // Runs that record functions take turns with others, so three slow ones of four say nothing.
    expect(paceStep(wholeRuns(16, (id) => (id >= 14 ? 14_000 : undefined))).step).toBeNull();
  });

  it("names a step of the pace once, and the next one too", () => {
    const named = [];
    let level = null;
    for (let count = 1; count <= 60; count += 1) {
      const pace = (id) => (id > 40 ? 15_000 : id > 16 ? 12_000 : undefined);
      const answer = paceStep(wholeRuns(count, pace), level);
      level = answer.level;
      if (answer.step !== null) named.push([count, answer.step.after.value]);
    }
    expect(named).toEqual([
      [20, 1.2],
      [44, 1.5],
    ]);
  });
});

describe("the jobs of landings", () => {
  const minute = 60_000;
  const time = (minutes) => new Date(minutes * minute).toISOString();
  const job = (name, { waited = 0, took, conclusion = "success" }) => ({
    name,
    conclusion,
    created_at: time(0),
    started_at: time(waited),
    completed_at: time(waited + took),
  });
  const run = (id) => ({ id, head_sha: `c${id}`, created_at: time(id) });
  const samples = (count, of) =>
    Array.from({ length: count }, (_, index) => index + 1).reduce(
      (kept, id) => addSample(kept, jobSample(run(id), of(id))),
      [],
    );

  it("count each family by its longest shard, and no job that took a stored result", () => {
    const jobs = [
      job("Tests (shard 1/2)", { took: 9, waited: 2 }),
      job("Tests (shard 2/2)", { took: 12, waited: 4 }),
      job("Tests (again)", { took: 10, waited: 3 }),
      job("ADE checks", { took: 0.1 }),
      job("ESLint and Prettier", { took: 30, conclusion: "failure" }),
    ];
    expect(jobSample(run(1), jobs)).toMatchObject({
      families: { Tests: 12 * minute },
      waitMs: 3 * minute,
    });
    expect(jobSample(run(1), [job("ADE checks", { took: 0.1 })])).toBeNull();
  });

  it("are named with the commits between which the time changed most", () => {
    const slower = samples(40, (id) => [job("Lint", { took: id > 22 ? 8 : 6 })]);
    const { levels, steps } = jobSteps(slower, { Lint: 6 * minute });
    expect(steps).toEqual([
      { family: "Lint", beforeMs: 6 * minute, afterMs: 8 * minute, from: "c21", to: "c24" },
    ]);
    expect(jobSteps(slower, levels).steps).toEqual([]);
  });

  it("are placed at the change itself, though the times after it swing", () => {
    const swinging = samples(40, (id) => [
      job("Lint", { took: id > 15 ? 8 + (id % 2) * 0.5 : 6 + (id % 2) * 0.5 }),
    ]);
    expect(jobSteps(swinging, { Lint: 6 * minute }).steps).toMatchObject([
      { from: "c14", to: "c17" },
    ]);
  });

  it("start from the least they took, and need twenty times of their own", () => {
    const faster = samples(40, (id) => [job("Lint", { took: id > 15 ? 4 : 6 })]);
    expect(jobSteps(faster, { Lint: 6 * minute }).levels).toEqual({ Lint: 4 * minute });
    expect(jobSteps(faster).levels).toEqual({ Lint: 4 * minute });
    const rare = samples(40, (id) => [
      job("Lint", { took: 6 }),
      ...(id % 3 === 0 || id === 40 ? [job("ADE checks", { took: 9 })] : []),
    ]);
    expect(jobSteps(rare, { "ADE checks": 2 * minute }).steps).toEqual([]);
    expect(samples(130, () => [job("Lint", { took: 6 })])).toHaveLength(120);
  });

  it("are not named for a few slow runs, nor for less than a minute", () => {
    const few = samples(40, (id) => [job("Lint", { took: id > 26 ? 20 : 6 })]);
    expect(jobSteps(few, { Lint: 6 * minute }).steps).toEqual([]);
    const short = samples(40, (id) => [job("Lint", { took: id > 15 ? 2.9 : 2 })]);
    expect(jobSteps(short, { Lint: 2 * minute }).steps).toEqual([]);
    const slight = samples(40, (id) => [job("Lint", { took: id > 15 ? 22 : 20 })]);
    expect(jobSteps(slight, { Lint: 20 * minute }).steps).toEqual([]);
  });

  it("say once that they wait for runners", () => {
    const waited = (count) => samples(count, () => [job("Lint", { took: 6, waited: 5 })]);
    expect(runnerWait(waited(59))).toEqual({ waiting: false, waitMs: null, began: false });
    expect(runnerWait(waited(60))).toMatchObject({ waiting: true, began: true });
    expect(runnerWait(waited(60), true)).toMatchObject({ waiting: true, began: false });
    const over = samples(120, (id) => [job("Lint", { took: 6, waited: id > 60 ? 1 : 9 })]);
    const calm = { waiting: false, waitMs: minute, began: false };
    expect(runnerWait(over, true)).toEqual(calm);
    expect(runnerWait(over, false)).toEqual(calm);
  });
});
