import {
  assertProviderOutputSchemaForSource,
  assertProviderPromptAsksNoHashCopy,
} from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  ownerRuleTurnJudgmentRequest,
  ownerRuleTurnSuspects,
  sha256,
  TURN_PROMISE_DONE_WHEN_CHARACTERS,
  TURN_PROMISE_REQUIREMENT,
  TURN_PROMISE_REQUIREMENT_ID,
  turnPromiseCheckInstruction,
  turnPromiseCheckRequest,
  turnPromiseDoneWhen,
  type OwnerRuleTurnEvidence,
} from "../src/index.js";

const owner = { ruleId: "rule_c57d6e8be3fe72776cb83c26", text: "Owner rule:\n# Korean" };
const evidence: OwnerRuleTurnEvidence = {
  basis: "turn",
  messages: ["기록을 확인할게요.", "Juno에게 넣을게요. 다음 단계: pli_1"],
  actions: ["read a.ts"],
  actionsCut: [],
  actionsNotShown: 0,
  messagesRetold: 0,
  earlierTurnNotRead: false,
  records: [],
  openWork: [{ itemId: "pli_1", title: "Ship it", doneWhen: "Merged", state: "yours" }],
};
const named = (rule: number, kind: "message" | "action", index: number, quote: string) => ({
  rule,
  outcome: "violated" as const,
  violations: [{ kind, index, quote }],
});

describe("the promise requirement Lervo gives the turn judgment (ADR-0747)", () => {
  it("is a fixed subject whose recorded hash is its text's", () => {
    expect(TURN_PROMISE_REQUIREMENT.ruleId).toBe(TURN_PROMISE_REQUIREMENT_ID);
    expect(TURN_PROMISE_REQUIREMENT.contentHash).toBe(sha256(TURN_PROMISE_REQUIREMENT.text));
    expect(Object.isFrozen(TURN_PROMISE_REQUIREMENT)).toBe(true);
  });

  it("gives the judgment each open record's done-when, cut to its bound", () => {
    const long = "x".repeat(TURN_PROMISE_DONE_WHEN_CHARACTERS + 50);
    expect(turnPromiseDoneWhen(long)).toHaveLength(TURN_PROMISE_DONE_WHEN_CHARACTERS);
    expect(turnPromiseDoneWhen("Merged")).toBe("Merged");
    expect(
      ownerRuleTurnJudgmentRequest({ rules: [owner, TURN_PROMISE_REQUIREMENT], evidence }),
    ).toMatchObject({
      untrustedRules: [{ position: 0 }, { position: 1, text: TURN_PROMISE_REQUIREMENT.text }],
      untrustedTurn: { openWork: [{ itemId: "pli_1", doneWhen: "Merged" }] },
    });
  });

  it("checks a named promise only in the last message, and an owner rule's break anywhere", () => {
    const rules = [owner, TURN_PROMISE_REQUIREMENT];
    const suspects = ownerRuleTurnSuspects({
      rules,
      evidence,
      answers: [
        // A progress line, an action, and the last message, each named for the promise.
        named(1, "message", 0, "확인할게요"),
        named(1, "action", 0, "read a.ts"),
        named(1, "message", 1, "Juno에게 넣을게요."),
        // The owner rule keeps every item it may name.
        named(0, "message", 0, "확인할게요"),
      ],
    });
    expect(suspects.map(({ rule, kind, index }) => ({ rule, kind, index }))).toEqual([
      { rule: 1, kind: "message", index: 1 },
      { rule: 0, kind: "message", index: 0 },
    ]);
  });

  it("names no promise in a turn with no message", () => {
    expect(
      ownerRuleTurnSuspects({
        rules: [TURN_PROMISE_REQUIREMENT],
        evidence: { ...evidence, messages: [] },
        answers: [named(0, "action", 0, "read a.ts")],
      }),
    ).toEqual([]);
  });

  it("checks a promise against the last message, the quote, and the open records as data", () => {
    const request = turnPromiseCheckRequest({
      lastMessage: evidence.messages[1]!,
      quote: "Juno에게 넣을게요.",
      openWork: evidence.openWork,
    });
    expect(() =>
      assertProviderOutputSchemaForSource(request.responseContract.schema, {
        ...request,
        responseContract: null,
      }),
    ).not.toThrow();
    expect(() => assertProviderPromptAsksNoHashCopy(turnPromiseCheckInstruction)).not.toThrow();
    expect(request).toMatchObject({
      task: "turn_promise_check",
      untrustedLastMessage: evidence.messages[1],
      untrustedQuote: "Juno에게 넣을게요.",
      untrustedOpenWork: evidence.openWork,
    });
  });

  it("gives another conversation's record to the promise's check alone (ADR-1118)", () => {
    const other = { itemId: "pli_2", title: "Count again", state: "yours" };
    const openWork = [...evidence.openWork, { ...other, elsewhere: true as const }];
    const judged = ownerRuleTurnJudgmentRequest({
      rules: [TURN_PROMISE_REQUIREMENT],
      evidence: { ...evidence, openWork },
    }) as unknown as { untrustedTurn: { openWork: unknown } };
    expect(judged.untrustedTurn.openWork).toEqual(evidence.openWork);
    const request = turnPromiseCheckRequest({ lastMessage: "m", quote: "m", openWork });
    expect(request).toMatchObject({ untrustedOpenWork: [...evidence.openWork, other] });
    expect(JSON.stringify(request)).not.toContain("elsewhere");
  });
});
