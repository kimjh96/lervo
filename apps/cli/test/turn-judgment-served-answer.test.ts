import { afterEach, describe, expect, it } from "vitest";

import {
  readSendBackRecord,
  TURN_JUDGMENT_PARKED_LIMIT_MS,
  TURN_JUDGMENT_PENDING_MS,
  writeTurnJudgments,
} from "@lervo/repository-knowledge-runtime";

import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import { judgeWholeTurn, turnJudgmentAtStop } from "../src/turn-judgment-stop.js";
import {
  TURN_JUDGMENT_HANDLER_LIMIT_MS,
  TURN_JUDGMENT_MARGIN_MS,
  TURN_JUDGMENT_MINIMUM_MS,
} from "../src/turn-judgment-time.js";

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

/** The deadline each `openAsk` of these ports was given, in the order the calls were opened. */
function deadlinesGiven(ports: Awaited<ReturnType<typeof setUp>>["ports"]) {
  const deadlines: number[] = [];
  const { openAsk } = ports;
  ports.openAsk = (provider, deadline) => {
    deadlines.push(deadline);
    return openAsk(provider, deadline);
  };
  return deadlines;
}

const WAITING = TURN_JUDGMENT_HANDLER_LIMIT_MS - TURN_JUDGMENT_MARGIN_MS;
const PARKED = TURN_JUDGMENT_PARKED_LIMIT_MS - TURN_JUDGMENT_MARGIN_MS;

describe("the time a turn judgment has (ADR-0907)", () => {
  it("has the parked limit once the answer is out, and the handler's while the answer waits", async () => {
    const served = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    const parked = deadlinesGiven(served.ports);
    await turnJudgmentAtStop(served.input, served.ports, () => {});
    expect(parked).toEqual([PARKED]);

    const inProcess = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    const waited = deadlinesGiven(inProcess.ports);
    await turnJudgmentAtStop(inProcess.input, inProcess.ports);
    expect(waited).toEqual([WAITING]);
  });

  it("keeps the handler's limit for a served Stop that still holds an earlier turn", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      contextEventId: "evt_turn000000",
    });
    earlier.ports.sendBack = sendBackUnwritten;
    await judgeWholeTurn(earlier.input, earlier.ports, false);
    const turn = await setUp({ lines: [assistant("m1", "이번 턴이에요.")] });
    const deadlines = deadlinesGiven(turn.ports);
    const held = await turnJudgmentAtStop(
      { ...turn.input, evidenceRoot: earlier.root },
      turn.ports,
      () => {},
    );
    expect(held).toContain("of an earlier turn");
    expect(deadlines).toEqual([WAITING]);
  });

  it("still waits for the record's lock when the calls ended past the handler's limit", async () => {
    const waits: (number | undefined)[] = [];
    const turn = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      writeRecord: (root, entries, options) => {
        waits.push(options.waitMs);
        return writeTurnJudgments(root, entries, options);
      },
    });
    let clock = 1_000;
    turn.ports.clock = () => clock;
    const { openAsk } = turn.ports;
    turn.ports.openAsk = async (provider, deadline) => {
      clock = 76_000;
      return openAsk(provider, deadline);
    };
    await turnJudgmentAtStop(turn.input, turn.ports, () => {});
    expect(waits.at(-1)).toBeGreaterThan(0);
    expect((await record(turn.root))[0]).toMatchObject({ status: "judged" });
  });

  it("gives a served second Stop the parked limit, and an in-process one the handler's", async () => {
    for (const [answerWaits, expected] of [
      [false, PARKED],
      [true, WAITING],
    ] as const) {
      const turn = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
      expect(await turnJudgmentAtStop(turn.input, turn.ports)).not.toBeNull();
      turn.closeMarker();
      turn.transcript.lines.push(assistant("m2", "고쳤어요."));
      const deadlines = deadlinesGiven(turn.ports);
      await turnJudgmentAtReenteredStop({ ...turn.input, answerWaits }, turn.ports);
      expect(deadlines).toEqual([expected]);
    }
  });

  it("leaves a second Stop the minimum to judge when its first write waits the lock out", async () => {
    let clock = 0;
    let lockHeld = false;
    const turn = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      writeRecord: async (root, entries, options) => {
        if (!lockHeld) return writeTurnJudgments(root, entries, options);
        // Another process keeps the lock for as long as this write waits for it.
        lockHeld = false;
        clock += options.waitMs;
        throw new Error("database is locked");
      },
    });
    turn.ports.clock = () => clock;
    await turnJudgmentAtStop(turn.input, turn.ports);
    turn.closeMarker();
    turn.transcript.lines.push(assistant("m2", "Now the English."));
    const left: number[] = [];
    const { openAsk } = turn.ports;
    turn.ports.openAsk = (provider, deadline) => {
      left.push(deadline - clock);
      return openAsk(provider, deadline);
    };
    lockHeld = true;
    await turnJudgmentAtReenteredStop(
      { ...turn.input, lastAssistantMessage: "Now the English." },
      turn.ports,
    );
    expect(clock).toBeGreaterThan(0);
    expect(left).toEqual([TURN_JUDGMENT_MINIMUM_MS]);
    expect((await record(turn.root))[0]!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Now the English." }],
    });
  });

  it("judges only the later words at a second Stop whose first judgment still runs, and keeps both", async () => {
    const turn = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    const { openAsk } = turn.ports;
    let secondStop: Promise<unknown> | undefined;
    turn.ports.openAsk = async (provider, deadline) => {
      // The first judgment's calls are open: the second `Stop` runs to its end before they answer.
      turn.ports.openAsk = openAsk;
      turn.transcript.lines.push(assistant("m2", "고쳤어요."));
      secondStop = turnJudgmentAtReenteredStop({ ...turn.input, answerWaits: false }, turn.ports);
      await secondStop;
      return openAsk(provider, deadline);
    };
    await turnJudgmentAtStop(turn.input, turn.ports, () => {});
    expect(secondStop).toBeDefined();
    // One judge call each: the second `Stop` did not judge the first one's words again.
    expect(turn.calls.filter((stage) => stage === "judge")).toHaveLength(2);
    expect((await record(turn.root))[0]).toMatchObject({
      status: "judged",
      violations: [{ quote: "Now the diffs." }],
      afterHold: { status: "judged", violations: [] },
    });
  });

  it("reads a judgment as abandoned only after the longest one has ended", () => {
    expect(TURN_JUDGMENT_PENDING_MS).toBeGreaterThan(TURN_JUDGMENT_PARKED_LIMIT_MS);
  });
});
