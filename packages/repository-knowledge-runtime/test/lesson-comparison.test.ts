import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  coverCall,
  lessonComparisonArm,
  lessonTrialRuns,
  MAXIMUM_LESSON_HOLDS,
  withoutUnansweredHold,
  type CoveredCall,
  type LessonComparisonRecord,
} from "../src/lesson-comparison.js";
import {
  LessonComparisonUnreadableError,
  readLessonComparisons,
  readLessonComparisonTrial,
  updateLessonComparison,
  writeLessonComparisonTrial,
} from "../src/lesson-comparison-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const TRIAL = "trial-1";
const now = new Date("2026-12-24T09:00:00.000Z");
/** The first turn name the trial puts in `arm`. */
const turnOf = (arm: "compare" | "control") => {
  for (let index = 0; ; index += 1)
    if (lessonComparisonArm(TRIAL, `evt_turn000${index}`) === arm) return `evt_turn000${index}`;
};
const call = (over: Partial<CoveredCall> = {}): CoveredCall => ({
  trialId: TRIAL,
  agentId: "agt_1",
  provider: "claude",
  transcriptPath: "/t.jsonl",
  turn: { key: turnOf("compare"), openedAt: now.toISOString() },
  lessons: 3,
  toolUseId: "toolu_1",
  kinds: ["commit"],
  digest: "a",
  now,
  ...over,
});
/** Whether each call was held, in order, and the record they leave. */
function sent(calls: readonly CoveredCall[]) {
  let record: LessonComparisonRecord | null = null;
  const held: boolean[] = [];
  for (const item of calls) {
    const covered = coverCall(record, item);
    record = covered.record;
    held.push(covered.held);
  }
  return { held, record: record! };
}
const outcomes = (record: LessonComparisonRecord) =>
  record.turns[0]!.calls.map(({ outcome }) => outcome);

describe("the comparison of a drafted step with the agent's lessons (ADR-0928)", () => {
  it("holds a call once and lets the same call run", () => {
    const { held, record } = sent([call(), call(), call()]);
    expect(held).toEqual([true, false, false]);
    expect(outcomes(record)).toEqual(["sent_same", "answers_hold", "answers_hold"]);
  });

  it("lets the changed call run, and holds the next one of another kind", () => {
    const { held, record } = sent([
      call(),
      call({ digest: "b" }),
      call({ digest: "c", kinds: ["push"] }),
    ]);
    expect(held).toEqual([true, false, true]);
    expect(outcomes(record)).toEqual(["sent_changed", "answers_hold", "held"]);
  });

  it("answers two calls held together each by its own", () => {
    const { held, record } = sent([
      call({ digest: "a" }),
      call({ digest: "b", kinds: ["push"] }),
      call({ digest: "b", kinds: ["push"] }),
      call({ digest: "a" }),
    ]);
    expect(held).toEqual([true, true, false, false]);
    expect(outcomes(record).slice(0, 2)).toEqual(["sent_same", "sent_same"]);
  });

  it("stops holding at the turn's limit, however few of its calls are kept", () => {
    const calls = Array.from({ length: MAXIMUM_LESSON_HOLDS + 30 }, (_, index) => {
      const one = call({ digest: `d${index}`, kinds: [`kind${index}`] });
      return [one, one];
    }).flat();
    const { held, record } = sent(calls);
    expect(held.filter(Boolean)).toHaveLength(MAXIMUM_LESSON_HOLDS);
    const [turn] = record.turns;
    expect(turn!.callsDropped).toBeGreaterThan(0);
    expect(turn!.calls.length + turn!.callsDropped).toBe(calls.length);
    expect(turn!.calls.at(-1)!.outcome).toBe("past_limit");
  });

  it("only counts a call of the control arm", () => {
    const turn = { key: turnOf("control"), openedAt: now.toISOString() };
    const { held, record } = sent([call({ turn }), call({ turn, digest: "b" })]);
    expect(held).toEqual([false, false]);
    expect(record.turns[0]).toMatchObject({ arm: "control", holds: 0 });
    expect(outcomes(record)).toEqual(["counted", "counted"]);
  });

  it("puts a call whose turn is unknown in no arm", () => {
    const { held, record } = sent([call({ turn: null })]);
    expect(held).toEqual([false]);
    expect(record).toMatchObject({ turns: [], unplacedCalls: 1 });
  });

  it("takes back a hold no answer carried, so the next call is held", () => {
    const { record } = sent([call()]);
    const back = withoutUnansweredHold(record, {
      turnKey: turnOf("compare"),
      digest: "a",
      at: now.toISOString(),
    });
    expect(back.turns[0]).toMatchObject({ holds: 0, calls: [] });
    expect(coverCall(back, call()).held).toBe(true);
  });

  it("puts about half of the turns in each arm", () => {
    const compared = Array.from({ length: 1000 }, (_, index) =>
      lessonComparisonArm(TRIAL, `evt_${index}`),
    ).filter((arm) => arm === "compare").length;
    expect(compared).toBeGreaterThan(440);
    expect(compared).toBeLessThan(560);
  });
});

describe("where a lesson comparison trial is kept (ADR-0928)", () => {
  const root = async () => {
    const path = await mkdtemp(resolve(tmpdir(), "lervo-lesson-comparison-"));
    roots.push(path);
    return path;
  };
  const session = { provider: "claude" as const, providerSessionId: "session-1" };
  const directory = (path: string) => resolve(path, ".lervo/state/knowledge/lesson-comparison");

  it("reads no trial where none was started, and writes nothing", async () => {
    const path = await root();
    expect(await readLessonComparisonTrial(path)).toBeNull();
    expect(await readLessonComparisons(path)).toEqual({ records: [], unreadable: 0 });
    expect(await readdir(path)).toEqual([]);
  });

  it("covers the time from its start up to its end", async () => {
    const path = await root();
    const trial = { id: TRIAL, startedAt: now.toISOString(), endsAt: "2026-12-25T09:00:00.000Z" };
    await writeLessonComparisonTrial(path, trial);
    expect(await readLessonComparisonTrial(path)).toEqual(trial);
    expect(lessonTrialRuns(trial, now)).toBe(true);
    expect(lessonTrialRuns(trial, new Date(trial.endsAt))).toBe(false);
  });

  it("keeps every call recorded at the same time", async () => {
    const path = await root();
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        updateLessonComparison(
          path,
          session,
          (current) => ({
            record: coverCall(current, call({ digest: `d${index}`, kinds: [`kind${index}`] }))
              .record,
            result: undefined,
          }),
          { waitMs: 5_000 },
        ),
      ),
    );
    const { records } = await readLessonComparisons(path);
    expect(records[0]!.turns[0]!.calls).toHaveLength(8);
  });

  it("never writes over a record that does not read, and counts it", async () => {
    const path = await root();
    const change = (current: LessonComparisonRecord | null) => ({
      record: coverCall(current, call()).record,
      result: undefined,
    });
    await updateLessonComparison(path, session, change, { waitMs: 200 });
    const [name] = await readdir(directory(path));
    await writeFile(resolve(directory(path), name!), "{");
    await expect(
      updateLessonComparison(path, session, change, { waitMs: 200 }),
    ).rejects.toBeInstanceOf(LessonComparisonUnreadableError);
    expect(await readLessonComparisons(path)).toEqual({ records: [], unreadable: 1 });
  });
});
