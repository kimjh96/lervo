import {
  assertProviderOutputSchemaForSource,
  assertProviderPromptAsksNoHashCopy,
} from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  ownerRuleTurnJudgmentRequest,
  parseTurnPromiseCheck,
  TURN_PROMISE_REQUIREMENT,
  turnPromiseCheckInstruction,
  turnPromiseCheckRequest,
  turnPromiseCheckWork,
  type OwnerRuleTurnEvidence,
} from "../src/index.js";
import { TURN_CHECK_RECORDS } from "../src/owner-rule-turn-check-work.js";

type OpenWork = OwnerRuleTurnEvidence["openWork"];

const id = (at: number) => `pli_${at.toString(16).padStart(8, "0")}${"0".repeat(16)}`;
const record = (at: number, more: Partial<OpenWork[number]> = {}): OpenWork[number] => ({
  itemId: id(at),
  title: `Work ${at}`,
  doneWhen: "Merged",
  state: "yours",
  ...more,
});
/** Records changed one minute apart, the first the longest ago. */
const changed = (count: number): OpenWork =>
  Array.from({ length: count }, (_, at) =>
    record(at, { changedAt: new Date(Date.UTC(2026, 11, 1, 0, at)).toISOString() }),
  );
const ids = (work: OpenWork) => work.map(({ itemId }) => itemId);

describe("the check of a promise (ADR-1131)", () => {
  it("asks about the last message, the quote, and the open records as data", () => {
    const openWork = [record(1, { elsewhere: true, others: true, changedAt: "2026-12-01" })];
    const request = turnPromiseCheckRequest({
      lastMessage: "I will ship it.",
      quote: "ship",
      openWork,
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
      untrustedLastMessage: "I will ship it.",
      untrustedQuote: "ship",
      untrustedOpenWork: [record(1)],
    });
    expect(JSON.stringify(request)).not.toMatch(/elsewhere|others|changedAt/u);
  });

  it("reads the agent's records changed last, newest first, and an older one the message names", () => {
    const work = changed(TURN_CHECK_RECORDS + 5);
    const newest = ids(work).slice(5).toReversed();
    expect(ids(turnPromiseCheckWork("Later.", work))).toEqual(newest);
    expect(ids(turnPromiseCheckWork("Then `pli_00000002`.", work))).toEqual([...newest, id(2)]);
    expect(ids(turnPromiseCheckWork(`Then ${id(2)}.`, work))).toEqual([...newest, id(2)]);
  });

  it("reads another agent's record only where the message names it, beside the agent's own bound", () => {
    const others = { elsewhere: true, others: true } as const;
    const work = [
      ...changed(TURN_CHECK_RECORDS),
      record(100, { ...others, changedAt: "2026-12-20" }),
      record(101, { ...others, changedAt: "2026-12-21" }),
    ];
    const own = ids(work).slice(0, TURN_CHECK_RECORDS).toReversed();
    expect(ids(turnPromiseCheckWork("Later.", work))).toEqual(own);
    expect(ids(turnPromiseCheckWork("Haru goes on (pli_00000064).", work))).toEqual([
      id(100),
      ...own,
    ]);
  });

  it("gives the judgment none of what only the check reads", () => {
    const request = ownerRuleTurnJudgmentRequest({
      rules: [TURN_PROMISE_REQUIREMENT],
      evidence: {
        basis: "turn",
        messages: ["Later."],
        messagesRetold: 0,
        actions: [],
        actionsCut: [],
        actionsNotShown: 0,
        earlierTurnNotRead: false,
        records: [],
        openWork: [
          record(1, { changedAt: "2026-12-01" }),
          record(2, { elsewhere: true }),
          record(3, { elsewhere: true, others: true }),
        ],
      },
    });
    expect(request).toMatchObject({ untrustedTurn: { openWork: [record(1)] } });
    expect(JSON.stringify(request)).not.toMatch(/elsewhere|"others"|changedAt/u);
  });

  const said = { schemaVersion: 1, promise: true, why: "Shipping it.", record: id(1) };
  it.each([
    ["a promise with a record it was given", {}, "no_violation"],
    ["words that promise nothing", { promise: false, record: null }, "no_violation"],
    ["a promise with no record", { record: null }, "violation"],
    ["a promise with a record it was not given", { record: id(2) }, "violation"],
    ["a promise with a part of a record's ID", { record: id(1).slice(0, 12) }, "violation"],
  ])("takes %s as decided by the record it names", (_name, answer, verdict) => {
    expect(parseTurnPromiseCheck({ ...said, ...answer }, [record(1)])).toBe(verdict);
  });

  it.each([
    null,
    "violation",
    { ...said, schemaVersion: 2 },
    { ...said, promise: "true" },
    { ...said, record: undefined },
    { schemaVersion: 1, verdict: "no_violation" },
  ])("refuses an answer outside its contract: %j", (answer) => {
    expect(() => parseTurnPromiseCheck(answer, [record(1)])).toThrow(TypeError);
  });
});
