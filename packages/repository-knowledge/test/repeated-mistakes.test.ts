import { describe, expect, it } from "vitest";

import {
  countRepeatOutcomes,
  measureRepeatedMistakes,
  parseRepeatedMistakeResponse,
  REPEATED_MISTAKE_EARLIER_REASONS,
  repeatedMistakeRequest,
  type RepeatedMistakeQuestion,
} from "../src/index.js";

const question: RepeatedMistakeQuestion = {
  now: { title: "Read the slot", reason: "An unreadable folder reads as free. No test covers it." },
  earlier: [
    { title: "Read the ledger", reason: "A ledger that fails to open is shown as empty." },
    { title: "Name the button", reason: "The button says OK." },
  ],
};

const said = (earlier: number, verdict: string, earlierQuote = "", nowQuote = "") => ({
  earlier,
  verdict,
  earlierQuote,
  nowQuote,
  mistake: verdict === "different" ? "" : "A failed read is shown as an empty result.",
});
const same = said(1, "same", "fails to open is shown as empty", "unreadable folder reads as free");
const answer = (each: unknown[], problems = ["unreadable reads as free"]) =>
  parseRepeatedMistakeResponse({ schemaVersion: 1, problems, each }, question);

describe("the repeated mistake question (ADR-1060)", () => {
  it("numbers the earlier reasons and cuts each to what its judge reads", () => {
    const long = { title: "long", reason: "가".repeat(2_401) };
    const request = repeatedMistakeRequest({ now: long, earlier: [long, question.earlier[0]!] });
    expect(request).toMatchObject({
      now: { work: "long", reason: "가".repeat(2_400) },
      earlier: [{ number: 1 }, { number: 2, work: "Read the ledger" }],
    });
  });

  it("counts a repeat when one earlier reason is quoted from both texts", () => {
    expect(answer([same, said(2, "different")])).toEqual({
      verdict: "repeats",
      earlier: [1],
      mistake: "A failed read is shown as an empty result.",
    });
  });

  it("proves nothing from words that are not in the texts, or from none", () => {
    const invented = said(1, "same", "shown as nothing", "unreadable folder reads as free");
    expect(answer([invented, said(2, "different")])).toEqual({ verdict: "unquoted" });
    const inventedNow = said(1, "same", "fails to open is shown as empty", "never written");
    expect(answer([inventedNow, said(2, "different")])).toEqual({ verdict: "unquoted" });
    expect(answer([said(1, "same", " ", " "), said(2, "different")])).toEqual({
      verdict: "unquoted",
    });
    expect(answer([said(1, "same_change", "x", "y"), said(2, "different")])).toEqual({
      verdict: "unquoted",
    });
    // A quoted repeat stands beside an unquoted one.
    expect(answer([same, said(2, "same", "x", "y")])).toMatchObject({ earlier: [1] });
  });

  it("does not take an unanswered earlier reason, or a reason without a problem, for a different one", () => {
    expect(answer([said(1, "different")])).toEqual({ verdict: "unknown" });
    expect(answer([said(1, "different"), said(1, "different")])).toEqual({ verdict: "unknown" });
    expect(answer([said(1, "different"), said(2, "different")], [])).toEqual({
      verdict: "unknown",
    });
    expect(answer([said(1, "different"), said(2, "different")])).toEqual({ verdict: "different" });
  });

  it("keeps the same defect of the same change apart from a repeat", () => {
    const change = { ...same, verdict: "same_change" };
    expect(answer([change, said(2, "different")])).toMatchObject({ verdict: "same_change" });
    expect(answer([change, said(2, "same", "says OK", "No test covers it")])).toMatchObject({
      verdict: "repeats",
      earlier: [2],
    });
  });

  it("refuses an answer outside its contract", () => {
    for (const each of [
      [said(3, "different")],
      [said(0, "different")],
      [said(1, "maybe")],
      [{ earlier: 1, verdict: "different" }],
      [null],
    ])
      expect(() => answer(each)).toThrow(TypeError);
    expect(() => parseRepeatedMistakeResponse(null, question)).toThrow(TypeError);
    expect(() =>
      parseRepeatedMistakeResponse({ schemaVersion: 2, problems: [], each: [] }, question),
    ).toThrow(TypeError);
    expect(REPEATED_MISTAKE_EARLIER_REASONS).toBe(10);
  });
});

describe("the repeated mistakes of a window (ADR-1060)", () => {
  it("divides by the judged corrections and bounds the share by those without an answer", () => {
    const outcomes = countRepeatOutcomes([
      "repeats",
      "same_change",
      "different",
      "different",
      "first",
      "unknown",
      "unquoted",
      "no_reason",
      "unjudged",
    ]);
    expect(measureRepeatedMistakes(outcomes)).toEqual({
      corrections: 9,
      judged: 4,
      repeated: 1,
      share: 1 / 4,
      undecided: 4,
      least: 1 / 8,
      most: 5 / 8,
      outcomes,
    });
  });

  it("gives no share for a window without a judged correction, never zero", () => {
    expect(measureRepeatedMistakes(countRepeatOutcomes(["first"]))).toMatchObject({
      corrections: 1,
      share: null,
      least: null,
      most: null,
    });
    expect(measureRepeatedMistakes(countRepeatOutcomes(["unjudged"]))).toMatchObject({
      share: null,
      least: 0,
      most: 1,
    });
  });
});
