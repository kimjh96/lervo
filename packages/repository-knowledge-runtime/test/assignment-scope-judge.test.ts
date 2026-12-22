import { describe, expect, it } from "vitest";

import { judgeAssignmentScope } from "../src/assignment-scope-judge.js";
import type { OwnerWordsReading } from "../src/instruction-capture-owner-turn.js";
import type { OwnerRuleTurnAsk, OwnerRuleTurnCallAnswer } from "../src/owner-rule-turn-judge.js";

const turn = (n: number, words: string) => ({
  messageId: `msg_${n}`,
  saidAt: `2026-12-22T0${n}:00:00.000Z`,
  words,
  cut: 0,
});
const words = (fields: Partial<OwnerWordsReading> = {}): OwnerWordsReading => ({
  turns: [turn(2, "모두에게 고쳐 주세요."), turn(1, "안녕하세요.")],
  beyondBound: 0,
  unreadable: 0,
  unaddressed: 0,
  ...fields,
});
const answered = (value: unknown): OwnerRuleTurnCallAnswer => ({ status: "answered", value });
const answer = (verdict: string, quote = "", leftOut = "") =>
  answered({ schemaVersion: 1, verdict, quote, leftOut });
const NARROWER = answer("narrower", "모두에게 고쳐 주세요.", "나머지가 빠졌어요.");
const confirms = answered({ schemaVersion: 1, verdict: "narrower" });
const refuses = answered({ schemaVersion: 1, verdict: "not_narrower" });

async function judged(answers: OwnerRuleTurnCallAnswer[], read = words()) {
  const requests: Record<string, unknown>[] = [];
  const ask: OwnerRuleTurnAsk = async ({ request }) => {
    requests.push(request as unknown as Record<string, unknown>);
    return answers[requests.length - 1]!;
  };
  const outcome = await judgeAssignmentScope({
    assignment: { title: "Rust 폴더", doneWhen: "Rust만 줄어요" },
    otherAssignments: ["다른 일"],
    words: read,
    ask,
  });
  return { outcome, requests };
}

describe("judging one assignment against the owner's words (ADR-0883)", () => {
  it("finds it narrower only when a second session, shown the quoted message alone, agrees", async () => {
    const { outcome, requests } = await judged([NARROWER, confirms]);
    expect(outcome).toEqual({
      result: "narrower",
      quote: "모두에게 고쳐 주세요.",
      leftOut: "나머지가 빠졌어요.",
      saidAt: "2026-12-22T02:00:00.000Z",
    });
    expect(requests[0]!.ownerWords).toMatchObject([
      { text: "안녕하세요." },
      { text: "모두에게 고쳐 주세요." },
    ]);
    expect(requests[1]!.ownerWords).toBe("모두에게 고쳐 주세요.");
    expect((await judged([NARROWER, refuses])).outcome).toEqual({ result: "not_confirmed" });
  });

  it("makes no call when the agent had no words of the owner", async () => {
    const { outcome, requests } = await judged([], words({ turns: [] }));
    expect(outcome).toEqual({ result: "unrelated" });
    expect(requests).toEqual([]);
  });

  it("is unchecked, never passed, when the judge was not given all the owner's words", async () => {
    const incomplete = { result: "unchecked", reason: "owner_words_incomplete" };
    for (const missing of [{ unreadable: 1 }, { unaddressed: 1 }, { beyondBound: 98 }]) {
      expect((await judged([answer("covers")], words(missing))).outcome).toEqual(incomplete);
      expect((await judged([], words({ ...missing, turns: [] }))).outcome).toEqual(incomplete);
      expect((await judged([NARROWER, refuses], words(missing))).outcome).toEqual(incomplete);
      // What the words read do ask for stands whatever the others say.
      expect((await judged([NARROWER, confirms], words(missing))).outcome.result).toBe("narrower");
    }
    const cut = words();
    const shortened = { ...cut, turns: cut.turns.map((turn) => ({ ...turn, cut: 5000 })) };
    expect((await judged([answer("covers")], shortened)).outcome).toEqual(incomplete);
    expect((await judged([NARROWER, refuses], shortened)).outcome).toEqual(incomplete);
    expect((await judged([NARROWER, confirms], shortened)).outcome.result).toBe("narrower");
  });

  it.each([
    ["call_failed", [{ status: "failed", reason: "call_failed" }]],
    ["timeout", [NARROWER, { status: "failed", reason: "timeout" }]],
    ["quote_not_found", [answer("narrower", "하지 않은 말", "나머지")]],
    ["response_invalid", [answered({ verdict: "covers" })]],
    ["response_invalid", [NARROWER, answered({ verdict: "narrower" })]],
  ] as [string, OwnerRuleTurnCallAnswer[]][])("is unchecked: %s", async (reason, answers) => {
    expect((await judged(answers)).outcome).toEqual({ result: "unchecked", reason });
  });
});
