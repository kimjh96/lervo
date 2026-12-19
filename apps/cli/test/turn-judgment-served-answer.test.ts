import { afterEach, describe, expect, it } from "vitest";

import { readSendBackRecord } from "@lervo/repository-knowledge-runtime";

import { judgeWholeTurn, turnJudgmentAtStop } from "../src/turn-judgment-stop.js";

import {
  assistant,
  LANGUAGE,
  record,
  removeRoots,
  RULE,
  sendBackUnwritten,
  setUp,
} from "./turn-judgment-fixture.js";

afterEach(removeRoots);

/** A served `Stop`'s early answer: when it was given, and how many provider calls were open then. */
function servedAnswer(opened: () => number) {
  const answered: { openedThen: number }[] = [];
  return { answered, holdsNothing: () => answered.push({ openedThen: opened() }) };
}

describe("a served Stop's answer before its own turn judgment (ADR-0845)", () => {
  it("answers before any provider call, and sends back what it found instead of the next Stop holding it", async () => {
    const turn = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    const served = servedAnswer(turn.opened);
    expect(await turnJudgmentAtStop(turn.input, turn.ports, served.holdsNothing)).toBeNull();
    expect(served.answered).toEqual([{ openedThen: 0 }]);
    const [own] = await record(turn.root);
    expect(own).toMatchObject({ status: "judged", violations: [{ quote: "Now the diffs." }] });
    // ADR-0854: the break goes back at the session's next tool call, not at its next Stop.
    const session = {
      provider: turn.input.provider,
      providerSessionId: turn.input.providerSessionId,
    };
    const sent = await readSendBackRecord(turn.root, session);
    expect(sent?.sendBacks).toMatchObject([
      { ruleId: RULE.ruleId, quote: "Now the diffs.", turn: { key: own!.turnKey, part: "turn" } },
    ]);
    // The next Stop finds the break already sent back: it answers once the rules are read, before
    // its own call, and holds nothing.
    const next = await setUp({
      lines: [assistant("m2", "다음 턴이에요.")],
      contextEventId: "evt_turn000002",
    });
    const answered = servedAnswer(next.opened);
    expect(
      await turnJudgmentAtStop(
        { ...next.input, evidenceRoot: turn.root },
        next.ports,
        answered.holdsNothing,
      ),
    ).toBeNull();
    expect(answered.answered).toEqual([{ openedThen: 0 }]);
    const entries = await record(turn.root);
    expect(entries.find((entry) => entry.turnKey === own!.turnKey)!.held).toBeUndefined();
  });

  it("answers before any provider call, and the next Stop holds what it found when its send-back was not written", async () => {
    const turn = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    turn.ports.sendBack = sendBackUnwritten;
    const served = servedAnswer(turn.opened);
    // The judgment goes on after the answer and finds the break, but holds nothing itself.
    expect(await turnJudgmentAtStop(turn.input, turn.ports, served.holdsNothing)).toBeNull();
    expect(served.answered).toEqual([{ openedThen: 0 }]);
    expect(turn.opened()).toBe(1);
    const [own] = await record(turn.root);
    expect(own).toMatchObject({ status: "judged", violations: [{ quote: "Now the diffs." }] });
    expect(own!.held).toBeUndefined();
    // The session's next first Stop has an earlier turn to hold, so its answer waits and holds it.
    const next = await setUp({
      lines: [assistant("m2", "다음 턴이에요.")],
      contextEventId: "evt_turn000002",
    });
    const waited = servedAnswer(next.opened);
    expect(
      await turnJudgmentAtStop(
        { ...next.input, evidenceRoot: turn.root },
        next.ports,
        waited.holdsNothing,
      ),
    ).toContain("of an earlier turn that ended at");
    expect(waited.answered).toEqual([]);
    const entries = await record(turn.root);
    const holder = entries.find((entry) => entry.turnKey !== own!.turnKey);
    expect(entries.find((entry) => entry.turnKey === own!.turnKey)).toMatchObject({
      held: true,
      heldBy: holder!.turnKey,
    });
  });

  it("answers once the rules are read when an earlier turn broke only a counted rule", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      contextEventId: "evt_turn000000",
      rules: [LANGUAGE],
    });
    await judgeWholeTurn(earlier.input, earlier.ports, false);
    const turn = await setUp({ lines: [assistant("m1", "이번 턴이에요.")], rules: [LANGUAGE] });
    const served = servedAnswer(turn.opened);
    expect(
      await turnJudgmentAtStop(
        { ...turn.input, evidenceRoot: earlier.root },
        turn.ports,
        served.holdsNothing,
      ),
    ).toBeNull();
    expect(served.answered).toEqual([{ openedThen: 0 }]);
  });

  it("keeps the in-process Stop's hold of its own turn when no early answer is asked for", async () => {
    const turn = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    expect(await turnJudgmentAtStop(turn.input, turn.ports)).toContain('"Now the diffs."');
    expect((await record(turn.root))[0]).toMatchObject({ status: "judged", held: true });
  });
});
