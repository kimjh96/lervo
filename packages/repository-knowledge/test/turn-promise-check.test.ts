import {
  assertProviderOutputSchemaForSource,
  assertProviderPromptAsksNoHashCopy,
} from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  parseTurnPromiseCheck,
  parseTurnPromiseSecondCheck,
  turnPromiseCheckInstruction,
  turnPromiseCheckRequest,
  type OwnerRuleTurnEvidence,
} from "../src/index.js";

type OpenWork = OwnerRuleTurnEvidence["openWork"];

const id = (at: number) => `pli_${at.toString(16).padStart(8, "0")}${"0".repeat(16)}`;
const record = (at: number, more: Partial<OpenWork[number]> = {}): OpenWork[number] => ({
  itemId: id(at),
  title: `Work ${at}`,
  doneWhen: "Merged",
  state: "yours",
  ...more,
});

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
    expect(() => parseTurnPromiseSecondCheck(answer, [record(1)])).toThrow(TypeError);
  });

  // ADR-1198: the first check read every record but `added` and confirmed the promise.
  it.each([
    ["a record only this reading was given", {}, "no_violation"],
    ["a record the first check read too", { record: id(2) }, "violation"],
    ["no record", { record: null }, "violation"],
    ["the same words as no promise", { promise: false, record: null }, "violation"],
    ["words that promise nothing, with a record", { promise: false }, "violation"],
  ])("clears a confirmed promise only by a new record: %s", (_name, answer, verdict) => {
    expect(parseTurnPromiseSecondCheck({ ...said, ...answer }, [record(1)])).toBe(verdict);
  });
});
