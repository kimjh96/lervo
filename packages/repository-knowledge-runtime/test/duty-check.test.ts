import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  type DutyCheckArm,
  dutyCheckArm,
  type DutyCheckTurn,
  type GivenAnswer,
  MAXIMUM_DUTY_PLACES,
  placeAnswer,
  withDuties,
  withoutUnsentPlace,
} from "../src/duty-check.js";
import { dutyCheckStore } from "../src/duty-check-store.js";
import {
  readLessonComparisonTrial,
  startLessonComparisonTrial,
} from "../src/lesson-comparison-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const TRIAL = "trial-1";
const now = new Date("2026-12-26T09:00:00.000Z");
/** The first turn name the trial puts in `arm`. */
const turnOf = (arm: DutyCheckArm) => {
  for (let index = 0; ; index += 1)
    if (dutyCheckArm(TRIAL, `evt_turn000${index}`) === arm) return `evt_turn000${index}`;
};
const entry = (id: string, contentHash = "sha256:1") =>
  ({ kind: "rule", id, title: `Title of ${id}`, contentHash }) as const;
const given = (over: Partial<GivenAnswer> = {}): GivenAnswer => ({
  trialId: TRIAL,
  provider: "claude",
  session: "sha256:session",
  agentId: "agt_1",
  transcriptPath: "/t.jsonl",
  turn: { key: turnOf("ask"), openedAt: now.toISOString() },
  entry: entry("rule_a"),
  toolUseId: "toolu_1",
  decision: "context",
  fits: true,
  now,
  ...over,
});
/** The turn the answers leave, and which of them asked. */
function after(answers: readonly GivenAnswer[]) {
  let turn: DutyCheckTurn | null = null;
  const asks = answers.map((answer) => {
    const placed = placeAnswer(turn, answer);
    turn = placed.turn;
    return placed.asks;
  });
  return { turn: turn!, asks };
}
const ids = (turn: DutyCheckTurn) => turn.places.map((place) => place.entry.id);
const DUTIES = { at: "2026-12-26T09:00:05.000Z", text: "1. Applies: yes. Evidence: tests ran." };

describe("the duties of a text an agent was just given (ADR-0974)", () => {
  it("asks once for each text, and again once its words changed", () => {
    const { turn, asks } = after([
      given(),
      given({ toolUseId: "toolu_2" }),
      given({ entry: entry("rule_a", "sha256:2") }),
    ]);
    expect(asks).toEqual([true, false, true]);
    expect(ids(turn)).toEqual(["rule_a", "rule_a"]);
  });

  it("records the same place in a control turn and asks nothing", () => {
    const control = { turn: { key: turnOf("control"), openedAt: now.toISOString() } };
    const { turn, asks } = after([given(control)]);
    expect(asks).toEqual([false]);
    expect(turn).toMatchObject({ arm: "control", places: [{ toolUseId: "toolu_1" }] });
  });

  it.each(["ask", "control"] as const)("names no more than its limit in an %s turn", (arm) => {
    const turn = { key: turnOf(arm), openedAt: now.toISOString() };
    const answers = Array.from({ length: MAXIMUM_DUTY_PLACES + 2 }, (_, index) =>
      given({ turn, entry: entry(`rule_${index}`) }),
    );
    expect(after(answers).turn).toMatchObject({ pastLimit: 2 });
    expect(after(answers).turn.places).toHaveLength(MAXIMUM_DUTY_PLACES);
  });

  it.each(["ask", "control"] as const)("counts an answer without room in an %s turn", (arm) => {
    const turn = { key: turnOf(arm), openedAt: now.toISOString() };
    const placed = after([given({ turn, fits: false })]);
    expect(placed).toMatchObject({ asks: [false], turn: { places: [], noRoom: 1 } });
  });

  it("takes back only the place its own answer made", () => {
    const later = new Date(now.getTime() + 1);
    const { turn } = after([given(), given({ entry: entry("rule_b"), now: later })]);
    expect(ids(withoutUnsentPlace(turn, { entry: entry("rule_b"), now: later }))).toEqual([
      "rule_a",
    ]);
    expect(ids(withoutUnsentPlace(turn, { entry: entry("rule_a"), now: later }))).toEqual([
      "rule_a",
      "rule_b",
    ]);
  });

  it("keeps the first duties written for a text", () => {
    const first = withDuties(after([given()]).turn, "rule_a", DUTIES);
    expect(first).toMatchObject({ result: "recorded", turn: { places: [{ duties: DUTIES }] } });
    const second = withDuties(first.turn, "rule_a", { ...DUTIES, text: "later" });
    expect(second).toMatchObject({
      result: "already_recorded",
      turn: { places: [{ duties: DUTIES }] },
    });
  });

  it("keeps the duties of the words asked for last", () => {
    const { turn } = after([given(), given({ entry: entry("rule_a", "sha256:2") })]);
    expect(withDuties(turn, "rule_a", DUTIES).turn.places.map(({ duties }) => duties)).toEqual([
      null,
      DUTIES,
    ]);
  });

  it("records nothing for a text it did not ask about", () => {
    const { turn } = after([given()]);
    expect(withDuties(turn, "rule_b", DUTIES)).toEqual({ turn, result: "not_asked" });
    const control = after([
      given({ turn: { key: turnOf("control"), openedAt: now.toISOString() } }),
    ]);
    expect(withDuties(control.turn, "rule_a", DUTIES).result).toBe("not_asked");
  });
});

describe("where a duty check trial is kept (ADR-0974)", () => {
  it("reads back its turns, and shares neither trial nor lock with a lesson trial", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-duty-check-"));
    roots.push(root);
    const trial = { id: TRIAL, startedAt: now.toISOString(), endsAt: "2026-12-27T09:00:00.000Z" };
    await dutyCheckStore.startTrial(root, trial);
    expect(await readLessonComparisonTrial(root)).toBeNull();
    await startLessonComparisonTrial(root, { ...trial, id: "trial-2" });
    expect(await dutyCheckStore.readTrial(root)).toEqual(trial);
    const { turn } = after([given()]);
    const place = { trialId: TRIAL, key: turn.key };
    await dutyCheckStore.updateTurn(root, place, () => ({ turn, result: null }), { waitMs: 200 });
    expect(await dutyCheckStore.readTurns(root, TRIAL)).toMatchObject({
      turns: [turn],
      unreadable: 0,
    });
  });

  it("does not take a turn of another shape for its own", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-duty-check-"));
    roots.push(root);
    const { turn } = after([given()]);
    const broken = { ...turn, places: [{ ...turn.places[0]!, decision: "held" as "deny" }] };
    const place = { trialId: TRIAL, key: turn.key };
    const write = () =>
      dutyCheckStore.updateTurn(root, place, () => ({ turn: broken, result: null }), {
        waitMs: 200,
      });
    await write();
    expect(await dutyCheckStore.readTurns(root, TRIAL)).toMatchObject({ turns: [], unreadable: 1 });
    await expect(write()).rejects.toThrow("cannot be read");
  });
});
