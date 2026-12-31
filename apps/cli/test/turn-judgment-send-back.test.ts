import { resolve } from "node:path";

import {
  claimLineCheck,
  finishLineCheck,
  readSendBackRecord,
  takeUndelivered,
  updateSendBackRecord,
  type JudgedWords,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { turnJudgmentAtStop } from "../src/turn-judgment-stop.js";

import {
  assistant,
  now,
  OTHER,
  record,
  removeRoots,
  RULE,
  setUp,
  twoRuleJudge,
} from "./turn-judgment-fixture.js";

afterEach(removeRoots);

const session = { provider: "claude" as const, providerSessionId: "session-1" };

/** One line check of the fixture transcript's lines `start` to `end`, whose offsets count lines. */
async function lineCheck(
  root: string,
  stretch: { start: number; end: number },
  breaks: { quote: string; at: number }[],
) {
  const path = resolve(root, "session.jsonl");
  const claim = await claimLineCheck(
    root,
    session,
    { path, size: stretch.end, ownStart: 0, now },
    { waitMs: 200 },
  );
  const violations = breaks.map((found) => ({ ruleId: RULE.ruleId, ...found }));
  const judged: JudgedWords = {
    source: "line_check",
    path,
    range: stretch,
    places: {
      from: stretch.start,
      messages: Array.from({ length: stretch.end - stretch.start }, (_, at) => stretch.start + at),
    },
    subjects: new Map([[RULE.ruleId, RULE.text]]),
    violations,
    send: violations,
    words: true,
    now,
  };
  await finishLineCheck(
    root,
    session,
    claim!,
    { end: stretch.end, unchecked: 0, retold: 0, judged },
    { waitMs: 200, now },
  );
}

/**
 * A turn whose line check sent its first message back at the next tool call, when the transcript
 * held one line; the agent wrote its second message, which breaks the same rule, after that.
 */
async function toldOnce() {
  const turn = await setUp({
    lines: [assistant("m1", "Now the diffs."), assistant("m2", "Now the tests.")],
  });
  await lineCheck(turn.root, { start: 0, end: 1 }, [{ quote: "Now the diffs.", at: 0 }]);
  await updateSendBackRecord(
    turn.root,
    session,
    (current) => ({ record: takeUndelivered(current!, now, 1, noneEnded).record, result: null }),
    { waitMs: 200 },
  );
  return turn;
}

/** No rule of these scenes has ended. */
const noneEnded = () => false;

const sendBacks = async (root: string) =>
  (await readSendBackRecord(root, session))?.sendBacks.map(({ quote, at, outcome }) => ({
    quote,
    at,
    outcome,
  }));

describe("a break repeated in the same turn after its send-back (ADR-0854)", () => {
  it("is held at the Stop and settles the send-back broken again, and later words never settle it kept", async () => {
    const turn = await toldOnce();
    const held = await turnJudgmentAtStop(turn.input, turn.ports);
    expect(held).toContain('"Now the tests."');
    expect(held).not.toContain('"Now the diffs."');
    const settled = [{ quote: "Now the diffs.", at: 0, outcome: "broken_again" }];
    expect(await sendBacks(turn.root)).toEqual(settled);
    // The next turn's line check reads its own clean words, none of this turn's after the delivery.
    turn.transcript.lines.push(assistant("m3", "고쳤어요."));
    await lineCheck(turn.root, { start: 2, end: 3 }, []);
    expect(await sendBacks(turn.root)).toEqual(settled);
  });

  it("is sent back on its own by a Stop that answers before judging", async () => {
    const turn = await toldOnce();
    expect(await turnJudgmentAtStop(turn.input, turn.ports, () => undefined)).toBeNull();
    expect(await sendBacks(turn.root)).toEqual([
      { quote: "Now the diffs.", at: 0, outcome: "broken_again" },
      { quote: "Now the tests.", at: 1, outcome: "pending" },
    ]);
  });
});

const toolCall = (id: string) =>
  JSON.stringify({
    type: "assistant",
    message: {
      id,
      model: "m",
      content: [{ type: "tool_use", id: `tool-${id}`, name: "Bash", input: { command: "ls" } }],
    },
  });

describe("a break after the last tool call when the record holds an undelivered send-back (ADR-0854)", () => {
  it("is held at the Stop, which leaves the earlier break to the send-back", async () => {
    // The line check at the tool call found the first message; its send-back would reach the agent
    // only at the next tool call, which comes after this turn ends.
    const turn = await setUp({
      lines: [assistant("m1", "Now the diffs."), toolCall("t1"), assistant("m2", "Now the tests.")],
    });
    await lineCheck(turn.root, { start: 0, end: 2 }, [{ quote: "Now the diffs.", at: 0 }]);
    const held = await turnJudgmentAtStop(turn.input, turn.ports);
    expect(held).toContain('"Now the tests."');
    expect(held).not.toContain('"Now the diffs."');
    expect(await sendBacks(turn.root)).toEqual([
      { quote: "Now the diffs.", at: 0, outcome: "pending" },
    ]);
  });
});

describe("a last message the transcript does not hold yet, after a send-back (ADR-0854)", () => {
  it("is left out of the rules a hold for another rule names (ADR-0945)", async () => {
    const turn = await setUp({
      lines: [
        assistant("m1", "Now the diffs."),
        toolCall("t1"),
        assistant("m2", "TODO 표시를 남겼어요."),
      ],
      rules: [RULE, OTHER],
      ask: twoRuleJudge(),
    });
    await lineCheck(turn.root, { start: 0, end: 2 }, [{ quote: "Now the diffs.", at: 0 }]);
    const held = await turnJudgmentAtStop(turn.input, turn.ports);
    expect(held).toContain("TODO");
    expect(held).not.toContain('"Now the diffs."');
    const [own] = await record(turn.root);
    expect(own!.violations.map((item) => item.ruleId).sort()).toEqual(
      [RULE.ruleId, OTHER.ruleId].sort(),
    );
    expect(own!.heldFor).toEqual([OTHER.ruleId]);
  });

  it("is held at the Stop as a break after the delivery", async () => {
    const turn = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      lastAssistantMessage: "Now the tests.",
    });
    await lineCheck(turn.root, { start: 0, end: 1 }, [{ quote: "Now the diffs.", at: 0 }]);
    await updateSendBackRecord(
      turn.root,
      session,
      (current) => ({ record: takeUndelivered(current!, now, 1, noneEnded).record, result: null }),
      { waitMs: 200 },
    );
    const held = await turnJudgmentAtStop(turn.input, turn.ports);
    expect(held).toContain('"Now the tests."');
    expect(held).not.toContain('"Now the diffs."');
    expect(await sendBacks(turn.root)).toEqual([
      { quote: "Now the diffs.", at: 0, outcome: "broken_again" },
    ]);
  });
});
