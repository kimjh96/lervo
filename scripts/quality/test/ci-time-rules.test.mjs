import { describe, expect, it } from "vitest";

import { commitsOfRise, riseIn } from "../lib/ci-time-change.mjs";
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

  it("is named once all of the newest four runs are slower, with where it slowed, and not again", () => {
    expect(slowedFiles(slowFrom(14, 20_000)).slowed).toEqual([]);
    const { slowed, levels } = slowedFiles(slowFrom(13, 20_000));
    expect(slowed).toEqual([
      { file: SLOW, beforeMs: 10_000, afterMs: 20_000, from: "c11", to: "c14" },
    ]);
    expect(slowedFiles(slowFrom(13, 20_000), levels)).toEqual({ slowed: [], levels });
    expect(levels[SLOW]).toMatchObject({ value: 20_000, revision: "c16" });
  });

  it("has to take two fifths and four seconds more", () => {
    expect(slowedFiles(slowFrom(13, 13_900)).slowed).toEqual([]);
    expect(slowedFiles(slowFrom(13, 14_000)).slowed).toHaveLength(1);
    const slowerThan = (usual, ms) =>
      slowedFiles(
        wholeRuns(16, (id, file) => (file === SLOW ? (id >= 13 ? ms : usual) : undefined)),
      );
    expect(slowerThan(5_000, 8_900).slowed).toEqual([]);
    expect(slowerThan(5_000, 9_000).slowed).toHaveLength(1);
    expect(slowerThan(20_000, 27_900).slowed).toEqual([]);
    expect(slowerThan(20_000, 28_000).slowed).toHaveLength(1);
  });

  it("is not a slow machine: neither every file of a run nor one file of three runs", () => {
    expect(slowedFiles(wholeRuns(16, (id) => (id >= 13 ? 15_000 : undefined))).slowed).toEqual([]);
    const spikes = wholeRuns(16, (id, file) => (file === SLOW && id >= 14 ? 80_000 : undefined));
    expect(slowedFiles(spikes).slowed).toEqual([]);
  });

  /** What each run of `runs` names of the slow file, as the sweep goes from run to run. */
  const namedOver = (count, time) => {
    let levels = {};
    const named = [];
    for (let last = 1; last <= count; last += 1) {
      const answer = slowedFiles(wholeRuns(last, time), levels);
      levels = answer.levels;
      named.push(...answer.slowed.map((one) => ({ run: last, ...one })));
    }
    return named;
  };
  const only = (time) => (id, file) => (file === SLOW ? time(id) : undefined);

  it("is named again when it slows once more, or got well and slowed again, with the new place", () => {
    const twice = namedOver(
      40,
      only((id) => (id > 25 ? 32_000 : id > 10 ? 20_000 : 10_000)),
    );
    expect(twice).toMatchObject([
      { run: 14, beforeMs: 10_000, from: "c9", to: "c12" },
      { run: 29, beforeMs: 20_000, afterMs: 32_000, from: "c24", to: "c27" },
    ]);
    const again = namedOver(
      44,
      only((id) => (id > 30 || (id > 8 && id <= 16) ? 20_000 : 10_000)),
    );
    expect(again).toMatchObject([{ run: 12 }, { run: 34, from: "c29", to: "c32" }]);
  });

  it("keeps where its last step began, also when it gets a little faster after it", () => {
    const last = wholeRuns(
      16,
      only((id) => (id > 4 ? 19_000 : 10_000)),
    );
    const level = { value: 20_000, revision: "c8", at: last[7].at, since: last[4].at };
    const { slowed, levels } = slowedFiles(last, { [SLOW]: level });
    expect(slowed).toEqual([]);
    expect(levels[SLOW]).toMatchObject({ value: 19_000, since: last[4].at });
  });

  it("is placed where it slowed, though one later run read it as fast as before", () => {
    const dips = namedOver(
      20,
      only((id) => (id >= 11 && id !== 14 ? 20_000 : 10_000)),
    );
    expect(dips).toMatchObject([{ run: 18, beforeMs: 10_000, from: "c9", to: "c12" }]);
  });

  it("is named though it grows a little with each run", () => {
    const grows = namedOver(
      40,
      only((id) => 15_000 * 1.03 ** id),
    );
    expect(grows.length).toBeGreaterThanOrEqual(2);
    expect(grows[0].beforeMs).toBeLessThan(18_000);
  });

  it("is compared with no more than twelve runs before, whatever order its times have", () => {
    const old = wholeRuns(30, (id, file) => (file === SLOW && id <= 14 ? 90_000 : undefined));
    expect(old).toHaveLength(16);
    const uneven = wholeRuns(16, (id, file) =>
      file === SLOW ? (id >= 13 ? 40_000 - id * 1_000 : 9_000 + ((id * 7) % 5) * 500) : undefined,
    );
    expect(slowedFiles(uneven).slowed).toMatchObject([
      { file: SLOW, beforeMs: 11_000, afterMs: 25_500 },
    ]);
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
    const kept = { [SLOW]: { value: 80_000, revision: "c1", at: few[0].at, since: null } };
    expect(slowedFiles(few)).toEqual({ slowed: [], levels: {} });
    expect(slowedFiles(few, kept)).toEqual({ slowed: [], levels: kept });
    expect(suiteStep(few)).toEqual({ level: null, step: null });
    expect(paceStep(few)).toEqual({ level: null, step: null });
  });
});

describe("a slow new test file", () => {
  const NEW = "test/new.test.ts";
  /** The new file comes with run 9 and takes `times` in its runs. */
  const added = (times) =>
    wholeRuns(
      8 + times.length,
      (id, file) => (file === NEW ? times[id - 9] : undefined),
      (id) => (id >= 9 ? [...FILES, NEW] : FILES),
    );
  it("is named when two runs in a row take thirty seconds, and not again", () => {
    const { added: named, levels } = slowNewFiles(added([47_000, 40_000]));
    expect(named).toEqual([{ file: NEW, afterMs: 40_000, from: "c8", to: "c9" }]);
    expect(slowNewFiles(added([47_000, 40_000, 41_000]), levels)).toEqual({ added: [], levels });
    expect(slowNewFiles(added([90_000, 29_000])).added).toEqual([]);
    expect(slowNewFiles(wholeRuns(10)).added).toEqual([]);
  });

  it("is named too when it grows within its first runs, and its later steps as any file's", () => {
    const named = slowNewFiles(added([10_000, 10_000, 60_000, 60_000]));
    expect(named.added).toEqual([{ file: NEW, afterMs: 60_000, from: "c8", to: "c11" }]);
    const later = added([...Array(6).fill(40_000), ...Array(4).fill(70_000)]);
    const [first] = Object.values(slowNewFiles(added([40_000, 40_000])).levels);
    expect(slowedFiles(later, { [NEW]: first }).slowed).toMatchObject([
      { file: NEW, beforeMs: 40_000, afterMs: 70_000 },
    ]);
  });

  it("is none in the watch's first runs, nor one that a run lacks", () => {
    expect(slowNewFiles(wholeRuns(6, () => 40_000)).added).toEqual([]);
    const since = (first, last, count) =>
      wholeRuns(
        count,
        (_, file) => (file === NEW ? 40_000 : undefined),
        (id) => (id >= first && id <= last ? [...FILES, NEW] : FILES),
      );
    expect(slowNewFiles(since(5, 6, 6)).added).toEqual([]);
    expect(slowNewFiles(since(9, 9, 10)).added).toEqual([]);
  });
});

describe("where a time rose", () => {
  it("is between the last low and the first high reading, with one more on either side", () => {
    expect(riseIn([6, 6, 6, 8, 8, 8], 6, 8)).toEqual({ first: 2, last: 4 });
    // One reading against the others does not move it, and neither does an older fall.
    expect(riseIn([6, 6, 6, 6, 8, 8, 6, 8, 8, 8], 6, 8)).toMatchObject({ first: 3 });
    expect(riseIn([15, 15, 6, 6, 6, 8, 8, 8], 6, 8)).toMatchObject({ last: 6 });
  });

  it("is after the last known low, when every reading had risen", () => {
    const risen = ["c5", "c6", "c7"].map((revision) => ({ value: 8, revision }));
    expect(commitsOfRise(risen, { value: 6, revision: "c2" }, 8)).toEqual({ from: "c2", to: "c6" });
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
  const step = (name, took) => ({
    name,
    conclusion: "success",
    started_at: time(0),
    completed_at: time(took),
  });
  /** `steps` are minutes by name; without them one step is the whole job. */
  const job = (name, { waited = 0, took, conclusion = "success", steps = { Work: took } }) => ({
    name,
    conclusion,
    created_at: time(0),
    started_at: time(waited),
    completed_at: time(waited + took),
    steps: Object.entries(steps).map((one) => step(...one)),
  });
  const run = (id) => ({ id, head_sha: `c${id}`, created_at: time(id) });
  /** A level measured in the first runs. */
  const level = (minutes, steps = { Work: minutes }) => ({
    value: minutes * minute,
    steps: Object.fromEntries(Object.entries(steps).map(([name, took]) => [name, took * minute])),
    revision: "c0",
    since: 1,
  });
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
      families: { Tests: { ms: 12 * minute, steps: { Work: 12 * minute } } },
      waitMs: 3 * minute,
    });
    expect(jobSample(run(1), [job("ADE checks", { took: 0.1 })])).toBeNull();
  });

  it("do not count where only their set-up ran, however long it took in all", () => {
    const setUp = { took: 0.6, steps: { Fetch: 0.2, Install: 0.2, Lint: 0.1 } };
    expect(jobSample(run(1), [job("Lint", setUp)])).toBeNull();
    const skipped = job("Lint", { took: 0.6, steps: { Lint: 0.5 } });
    skipped.steps[0].conclusion = "skipped";
    expect(jobSample(run(1), [skipped])).toBeNull();
    const worked = job("Lint", { took: 0.6, steps: { Fetch: 0.05, Types: 0.1, Lint: 0.25 } });
    expect(jobSample(run(1), [worked]).families.Lint.steps).toEqual({
      Types: 0.1 * minute,
      Lint: 0.25 * minute,
    });
  });

  describe("on slower machines", () => {
    const usual = { Lint: 5, Types: 1, Layers: 0.5, Docs: 0.5, Download: 0.4 };
    /** Machines differ from run to run; a download takes its own time. */
    const machine = (id) => 1 + (id % 5) * 0.02;
    const runs = (after, from = 23) =>
      samples(40, (id) => {
        const grown = (name) => (id >= from ? (after[name] ?? 1) : 1);
        const steps = Object.fromEntries(
          Object.entries(usual).map(([name, took]) => [
            name,
            took * grown(name) * (name === "Download" ? 1 + (id % 3) * 0.1 : machine(id)),
          ]),
        );
        const took = Object.values(steps).reduce((sum, one) => sum + one, 0);
        return [job("Lint", { took, steps })];
      });
    const before = { Lint: level(7.4, usual) };

    it("are not named, and say how much slower all their steps are", () => {
      const slow = runs({ Lint: 1.3, Types: 1.3, Layers: 1.3, Docs: 1.3 });
      const answer = jobSteps(slow, before);
      expect(answer.steps).toEqual([]);
      expect(answer.levels).toEqual(before);
      expect(answer.slow).toEqual({ Lint: { ratio: expect.closeTo(1.321, 2), runs: 1 } });
    });

    it("are not named while only some of the newest runs had a slow machine", () => {
      const all = { Lint: 4, Types: 4, Layers: 4, Docs: 4 };
      const coming = jobSteps(runs(all, 25), { Lint: level(6.9, usual) });
      expect(coming).toMatchObject({ steps: [], slow: { Lint: {} } });
    });

    it("are named when one step alone grew, also the one beside the longest", () => {
      const lint = jobSteps(runs({ Lint: 1.5 }), before);
      expect(lint.slow).toEqual({});
      expect(lint.steps).toMatchObject([{ family: "Lint", from: "c21", to: "c24" }]);
      expect(jobSteps(runs({ Types: 4 }), before).steps).toMatchObject([{ family: "Lint" }]);
    });

    it("are named with what grew beyond the machine", () => {
      const both = jobSteps(runs({ Lint: 1.9, Types: 1.2, Layers: 1.2, Docs: 1.2 }), before);
      expect(both.steps).toMatchObject([{ pace: expect.closeTo(1.227, 2) }]);
    });

    it("are judged without a pace when only a download went with them", () => {
      const alone = samples(40, (id) => {
        const steps = {
          Lint: (id > 15 ? 7 : 5) * machine(id),
          Download: (id > 15 ? 0.6 : 0.4) * (1 + (id % 2) * 0.9),
        };
        return [job("Lint", { took: steps.Lint + steps.Download, steps })];
      });
      const from = { Lint: level(5.5, { Lint: 5, Download: 0.4 }) };
      expect(jobSteps(alone, from)).toMatchObject({ steps: [{ pace: null }], slow: {} });
    });

    it("are told by the middle one of their steps, whatever one of them did", () => {
      const slow = { Lint: 1.4, Types: 1.4, Layers: 1.4, Docs: 1.4 };
      expect(jobSteps(runs({ ...slow, Docs: 0.5 }), before)).toMatchObject({
        steps: [],
        slow: { Lint: {} },
      });
      expect(jobSteps(runs({ Lint: 1.5, Docs: 3 }), before)).toMatchObject({
        steps: [{ pace: expect.closeTo(1.04, 2) }],
        slow: {},
      });
    });

    it("are judged without a pace by a step that few runs had, or that is new", () => {
      const slow = (had) =>
        samples(40, (id) => {
          const pace = machine(id) * (id > 15 ? 1.5 : 1);
          const steps = { Lint: 5 * pace, ...(had(id) ? { Types: pace } : {}) };
          return [job("Lint", { took: 6 * pace, steps })];
        });
      const unpaced = { steps: [{ pace: null }], slow: {} };
      const known = { Lint: level(6, { Lint: 5, Types: 1 }) };
      expect(
        jobSteps(
          slow((id) => id > 5),
          known,
        ),
      ).toMatchObject(unpaced);
      expect(
        jobSteps(
          slow((id) => id < 21 || id > 31),
          known,
        ),
      ).toMatchObject(unpaced);
      const always = slow(() => true);
      expect(jobSteps(always, known)).toMatchObject({ steps: [], slow: { Lint: {} } });
      expect(jobSteps(always, { Lint: level(6, { Lint: 5 }) })).toMatchObject(unpaced);
    });

    /** What is said of the job while it goes from run to run, and the state after the last. */
    const over = (count, grown) => {
      const said = [];
      let [levels, slow] = [{}, {}];
      for (let last = 1; last <= count; last += 1) {
        const all = samples(last, (id) => {
          const steps = {
            Lint: 5 * machine(id) * grown(id),
            Layers: 0.5 * machine(id) * grown(id),
          };
          return [job("Lint", { took: steps.Lint + steps.Layers, steps })];
        });
        const answer = jobSteps(all, levels, slow);
        ({ levels, slow } = answer);
        said.push(...answer.lasting.map(({ ratio }) => [last, ratio]));
        expect(answer.steps).toEqual([]);
      }
      return { said, slow };
    };

    it("are named once when it stays so, and again when it grows on", () => {
      expect(over(93, (id) => (id > 40 ? 1.5 : 1))).toMatchObject({
        said: [],
        slow: { Lint: { runs: 39 } },
      });
      const stays = over(170, (id) => (id > 40 ? 1.5 : 1));
      expect(stays).toEqual({ said: [[94, expect.closeTo(1.5, 1)]], slow: {} });
      const growing = over(300, (id) => 1.03 ** Math.max(0, (id - 40) / 10));
      expect(growing.said.length).toBeGreaterThan(1);
    });

    it("are forgotten when the machines are fast again, and kept while the job does not run", () => {
      const hours = over(120, (id) => (id > 40 && id < 70 ? 1.5 : 1));
      expect(hours).toEqual({ said: [], slow: {} });
      const other = samples(20, () => [job("Types", { took: 6 })]);
      const kept = { Lint: { ratio: 1.3, runs: 7 } };
      expect(jobSteps(other, {}, kept).slow).toEqual(kept);
    });

    it("never gain a faster pace from a step that got faster", () => {
      const faster = jobSteps(runs({ Types: 0.5, Layers: 0.5 }), { Lint: level(6.5, usual) });
      expect(faster).toMatchObject({ steps: [], slow: {} });
    });
  });

  it("are named with the commits between which the time changed most", () => {
    const slower = samples(40, (id) => [job("Lint", { took: id > 22 ? 8 : 6 })]);
    const { levels, steps } = jobSteps(slower, { Lint: level(6) });
    expect(steps).toEqual([
      {
        family: "Lint",
        beforeMs: 6 * minute,
        afterMs: 8 * minute,
        pace: null,
        from: "c21",
        to: "c24",
      },
    ]);
    expect(jobSteps(slower, levels).steps).toEqual([]);
  });

  /** What each run names of the job, as the sweep goes from run to run. */
  const stepsOver = (count, took) => {
    let levels = {};
    const named = [];
    for (let last = 1; last <= count; last += 1) {
      const answer = jobSteps(
        samples(last, (id) => [job("Lint", { took: took(id) })]),
        levels,
      );
      levels = answer.levels;
      named.push(...answer.steps);
    }
    return named;
  };

  it("are not blamed on what made them faster, nor twice on the same change", () => {
    expect(stepsOver(110, (id) => (id > 80 ? 8 : id > 40 ? 6 : 15))).toEqual([
      {
        family: "Lint",
        beforeMs: 6 * minute,
        afterMs: 8 * minute,
        pace: null,
        from: "c79",
        to: "c82",
      },
    ]);
    expect(stepsOver(110, (id) => (id > 70 ? 18 : id > 30 ? 15 : 10))).toMatchObject([
      { beforeMs: 10 * minute, from: "c29", to: "c32" },
      { beforeMs: 15 * minute, from: "c69", to: "c72" },
    ]);
  });

  it("keep their order when an earlier run is found later", () => {
    const late = [1, 3, 2].reduce(
      (kept, id) => addSample(kept, jobSample(run(id), [job("Lint", { took: 6 })])),
      [],
    );
    expect(late.map(({ id }) => id)).toEqual([1, 2, 3]);
  });

  it("are placed at the change itself, though the times after it swing", () => {
    const swinging = samples(40, (id) => [
      job("Lint", { took: id > 15 ? 8 + (id % 2) * 0.5 : 6 + (id % 2) * 0.5 }),
    ]);
    expect(jobSteps(swinging, { Lint: level(6) }).steps).toMatchObject([
      { from: "c14", to: "c17" },
    ]);
  });

  it("start from the least they took, and need twenty times of their own", () => {
    const faster = samples(40, (id) => [job("Lint", { took: id > 15 ? 4 : 6 })]);
    expect(jobSteps(faster, { Lint: level(6) }).levels).toEqual({
      Lint: { ...level(4), revision: "c40", since: 21 },
    });
    expect(jobSteps(faster).levels).toEqual({
      Lint: { ...level(4), revision: "c40", since: 21 },
    });
    const rare = samples(40, (id) => [
      job("Lint", { took: 6 }),
      ...(id % 3 === 0 || id === 40 ? [job("ADE checks", { took: 9 })] : []),
    ]);
    expect(jobSteps(rare, { "ADE checks": level(2) }).steps).toEqual([]);
    expect(samples(130, () => [job("Lint", { took: 6 })])).toHaveLength(120);
  });

  it("are not named for a few slow runs, nor for less than a minute", () => {
    const few = samples(40, (id) => [job("Lint", { took: id > 26 ? 20 : 6 })]);
    expect(jobSteps(few, { Lint: level(6) }).steps).toEqual([]);
    const short = samples(40, (id) => [job("Lint", { took: id > 15 ? 2.9 : 2 })]);
    expect(jobSteps(short, { Lint: level(2) }).steps).toEqual([]);
    const slight = samples(40, (id) => [job("Lint", { took: id > 15 ? 22 : 20 })]);
    expect(jobSteps(slight, { Lint: level(20) }).steps).toEqual([]);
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
