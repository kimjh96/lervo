import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  coverCall,
  lessonComparisonArm,
  MAXIMUM_LESSON_HOLDS,
  withoutUnsentHold,
  withRefusedAnswer,
  type CoveredCall,
  type DraftRelation,
  type LessonComparisonTurn,
} from "../src/lesson-comparison.js";
import {
  countUnnamedTurnCall,
  readLessonComparisonTrial,
  readLessonComparisonTurns,
  startLessonComparisonTrial,
  updateLessonComparisonTurn,
  writeLessonComparisonTrial,
} from "../src/lesson-comparison-store.js";
import { turnTrialRuns } from "../src/turn-trial.js";
import { TurnTrialUnreadableError } from "../src/turn-trial-store.js";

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
  session: "sha256:session",
  transcriptPath: "/t.jsonl",
  turn: { key: turnOf("compare"), openedAt: now.toISOString() },
  lessons: 3,
  toolUseId: `toolu_${over.digest ?? "a"}`,
  kinds: ["commit"],
  digest: "a",
  now,
  ...over,
});
/** Whether each call was held, in order, and the turn they leave; `relation` answers each ask. */
function sent(
  calls: readonly CoveredCall[],
  relation: DraftRelation = "later",
  from: LessonComparisonTurn | null = null,
) {
  let turn = from;
  const held: boolean[] = [];
  for (const item of calls) {
    const relations = new Map<string, DraftRelation>();
    let covered = coverCall(turn, item, relations);
    while ("ask" in covered) {
      relations.set(covered.ask, relation);
      covered = coverCall(turn, item, relations);
    }
    turn = covered.turn;
    held.push(covered.held);
  }
  return { held, turn: turn! };
}
const states = (turn: LessonComparisonTurn) => turn.holds.map(({ state }) => state);

describe("the comparison of a drafted step with the agent's lessons (ADR-0928)", () => {
  it("holds a call once and lets the same call run", () => {
    const { held, turn } = sent([call(), call(), call()]);
    expect(held).toEqual([true, false, false]);
    expect(states(turn)).toEqual(["sent_same"]);
    expect(turn.calls).toBe(3);
  });

  it("lets the changed call run, and holds the next one of another kind", () => {
    const { held, turn } = sent([
      call(),
      call({ digest: "b" }),
      call({ digest: "c", kinds: ["push"] }),
    ]);
    expect(held).toEqual([true, false, true]);
    expect(states(turn)).toEqual(["sent_changed", "waiting"]);
    expect(turn.holds[0]!.answer).toMatchObject({ toolUseId: "toolu_b", digest: "b" });
  });

  it("holds each of two calls drafted in one message, and lets each run once sent again", () => {
    const together = sent([call(), call({ digest: "b" })], "together");
    expect(together.held).toEqual([true, true]);
    const again = sent([call(), call({ digest: "c" })], "later", together.turn);
    expect(again.held).toEqual([false, false]);
    expect(states(again.turn)).toEqual(["sent_same", "sent_changed"]);
  });

  it("does not say a step was changed when it cannot tell that the refusal was read", () => {
    const { held, turn } = sent([call(), call({ digest: "b" })], "unknown");
    expect(held).toEqual([true, false]);
    expect(states(turn)).toEqual(["unclear"]);
    const unnamed = call({ digest: "b", toolUseId: null });
    expect(states(sent([call(), unnamed]).turn)).toEqual(["unclear"]);
  });

  it("lets an answer another check refused run when it is sent again, and waits until then", () => {
    const { turn } = sent([call(), call({ digest: "b" })]);
    const refused = withRefusedAnswer(turn, { at: now.toISOString(), digest: "b" });
    expect(states(refused)).toEqual(["waiting"]);
    const again = coverCall(refused, call({ digest: "b" }));
    expect(again).toMatchObject({ held: false, answers: true });
    expect(states(sent([call({ digest: "c" })], "later", refused).turn)).toEqual(["sent_changed"]);
  });

  it("keeps the first call and every hold of a long turn, and stops holding at its limit", () => {
    const calls = Array.from({ length: 500 }, (_, index) => {
      const one = call({ digest: `d${index}`, kinds: [`kind${index}`] });
      return [one, one];
    }).flat();
    const { held, turn } = sent(calls);
    expect(held.filter(Boolean)).toHaveLength(MAXIMUM_LESSON_HOLDS);
    expect(turn).toMatchObject({ calls: 1000, firstCall: { toolUseId: "toolu_d0" } });
    expect(turn.holds.map(({ draft }) => draft.digest)).toEqual(
      Array.from({ length: MAXIMUM_LESSON_HOLDS }, (_, index) => `d${index}`),
    );
    expect(turn.pastLimit).toBe(1000 - 2 * MAXIMUM_LESSON_HOLDS);
  });

  it("only counts a call of the control arm, and keeps its first call the same way", () => {
    const turn = { key: turnOf("control"), openedAt: now.toISOString() };
    const control = sent([call({ turn }), call({ turn, digest: "b" })]);
    expect(control.held).toEqual([false, false]);
    expect(control.turn).toMatchObject({
      arm: "control",
      calls: 2,
      holds: [],
      firstCall: { toolUseId: "toolu_a" },
    });
  });

  it("takes back a hold no answer carried, so the next call is held", () => {
    const back = withoutUnsentHold(sent([call()]).turn, { digest: "a", at: now.toISOString() });
    expect(back.holds).toEqual([]);
    expect(sent([call()], "later", back).held).toEqual([true]);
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
  const directory = (path: string) =>
    resolve(path, ".lervo/state/knowledge/lesson-comparison", TRIAL);
  const trial = { id: TRIAL, startedAt: now.toISOString(), endsAt: "2026-12-25T09:00:00.000Z" };
  /** Records one covered call of the turn `key`. */
  const record = (path: string, key: string, over: Partial<CoveredCall> = {}, waitMs = 5_000) =>
    updateLessonComparisonTurn(
      path,
      { trialId: TRIAL, key },
      (current) => {
        const covered = coverCall(
          current,
          call({ turn: { key, openedAt: now.toISOString() }, ...over }),
        );
        if ("ask" in covered) throw new Error("Not asked here.");
        return { turn: covered.turn, result: covered.held };
      },
      { waitMs },
    );

  it("reads no trial where none was started, and writes nothing", async () => {
    const path = await root();
    expect(await readLessonComparisonTrial(path)).toBeNull();
    expect(await readLessonComparisonTurns(path, TRIAL)).toEqual({
      turns: [],
      outside: { unnamedTurn: 0, trialFull: 0 },
      unreadable: 0,
    });
    expect(await readdir(path)).toEqual([]);
  });

  it("covers the time from its start up to its end", async () => {
    const path = await root();
    await writeLessonComparisonTrial(path, trial);
    expect(await readLessonComparisonTrial(path)).toEqual(trial);
    expect(turnTrialRuns(trial, now)).toBe(true);
    expect(turnTrialRuns(trial, new Date(trial.endsAt))).toBe(false);
  });

  it("keeps every turn of a session, however many it has", async () => {
    const path = await root();
    for (let index = 0; index < 300; index += 1) await record(path, `evt_${index}`);
    const { turns } = await readLessonComparisonTurns(path, TRIAL);
    expect(new Set(turns.map(({ key }) => key)).size).toBe(300);
  });

  it("takes no new turn in either arm once it is full, counts it, and goes on with the old", async () => {
    const path = await root();
    await record(path, "evt_old");
    await Promise.all(
      Array.from({ length: 16_383 }, (_, index) =>
        writeFile(resolve(directory(path), `${index.toString(16).padStart(32, "0")}.json`), ""),
      ),
    );
    expect(await record(path, "evt_new")).toBeNull();
    expect(await record(path, "evt_old")).not.toBeNull();
    expect((await readLessonComparisonTurns(path, TRIAL)).outside.trialFull).toBe(1);
  }, 30_000);

  it("keeps every call recorded at the same time", async () => {
    const path = await root();
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        record(path, turnOf("compare"), { digest: `d${index}`, kinds: [`kind${index}`] }),
      ),
    );
    const { turns } = await readLessonComparisonTurns(path, TRIAL);
    expect(turns[0]).toMatchObject({ calls: 8 });
    expect(turns[0]!.holds).toHaveLength(8);
  });

  it("counts a call whose turn has no name outside both arms", async () => {
    const path = await root();
    await countUnnamedTurnCall(path, TRIAL, { waitMs: 200 });
    await countUnnamedTurnCall(path, TRIAL, { waitMs: 200 });
    expect(await readLessonComparisonTurns(path, TRIAL)).toMatchObject({
      turns: [],
      outside: { unnamedTurn: 2, trialFull: 0 },
    });
  });

  it("never writes over a turn that does not read, and counts it", async () => {
    const path = await root();
    await record(path, "evt_1");
    const [name] = await readdir(directory(path));
    await writeFile(resolve(directory(path), name!), "{");
    await expect(record(path, "evt_1")).rejects.toBeInstanceOf(TurnTrialUnreadableError);
    expect(await readLessonComparisonTurns(path, TRIAL)).toMatchObject({
      turns: [],
      unreadable: 1,
    });
  });

  it("removes the turns of an old trial only 90 days after they last changed", async () => {
    const path = await root();
    const parent = resolve(directory(path), "..");
    for (const [name, days] of [
      ["old", 91],
      ["recent", 89],
    ] as const) {
      await mkdir(resolve(parent, name), { recursive: true });
      const at = new Date(now.getTime() - days * 86_400_000);
      await utimes(resolve(parent, name), at, at);
    }
    await startLessonComparisonTrial(path, trial);
    expect((await readdir(parent)).sort()).toEqual(["recent", "trial.json"]);
  });
});
