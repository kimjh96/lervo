import { describe, expect, it } from "vitest";

import {
  MAXIMUM_COMPARED_PAIRS,
  MAXIMUM_COMPARED_TEXT_CHARACTERS,
  readRuleComparison,
  type ComparedRequestTexts,
} from "../src/index.js";

// ADR-0959: a kept comparison holds only text the check was really given, and says what is unknown.

const given: ComparedRequestTexts = {
  untrustedOwnerText: "Tell me first. Keep it short.",
  untrustedPrecedingAgentTurn: "Shall I post the notes?",
  untrustedOwnerQuotes: ["Tell me first."],
  untrustedEarlierTurns: [
    { ownerTurn: "The release notes are wrong.", precedingAgentTurn: "I fixed the notes page." },
  ],
  untrustedCitedSections: [{ text: "## Notes\n\nName every\n  changed command." }],
  replaces: [{ text: "Post notes on Mondays." }, { text: null }],
  restates: { text: "Notes stay in English." },
  corrects: { text: "Tell the team first." },
  proposedRule: {
    title: "Tell the owner first",
    statement: "Tell the owner before posting release notes. Keep the notes short.",
    exceptions: ["Typo fixes need no word."],
  },
};
const pair = (words: string, ruleText: string, judgment = "same") => ({
  words,
  ruleText,
  judgment,
});
const read = (...pairs: unknown[]) => readRuleComparison(pairs, given);

describe("what the independent check compared (ADR-0959)", () => {
  it.each([
    ["Tell me first.", "owner_words"],
    ["The release notes are wrong.", "earlier_owner_words"],
    ["Name every changed command.", "cited_section"],
    ["Post notes on Mondays.", "earlier_rule"],
    ["Notes stay in English.", "earlier_rule"],
    ["Tell the team first.", "earlier_rule"],
    ["Shall I post the notes?", "answered_reply"],
    ["I fixed the notes page.", "answered_reply"],
  ])("finds itself where %s stands", (words, source) => {
    expect(read(pair(words, "Tell the owner first"))).toMatchObject({
      status: "compared",
      pairs: [{ words: { text: words, source }, ruleText: "Tell the owner first" }],
    });
  });

  it("names words the owner said as the owner's, though a reply repeats them", () => {
    const repeated = { ...given, untrustedPrecedingAgentTurn: "Tell me first." };
    expect(
      readRuleComparison([pair("Tell me first.", "Tell the owner first")], repeated),
    ).toMatchObject({ pairs: [{ words: { source: "owner_words" } }] });
  });

  it("keeps what the rule adds without words, and what it drops without rule text", () => {
    expect(
      read(pair("", "Typo fixes need no word.", "added"), pair("Keep it short.", "", "dropped")),
    ).toMatchObject({
      unverifiedPairs: 0,
      pairs: [
        { words: null, ruleText: "Typo fixes need no word.", judgment: "added" },
        { words: { text: "Keep it short." }, ruleText: null, judgment: "dropped" },
      ],
    });
  });

  it("leaves out and counts a pair it cannot confirm", () => {
    const good = pair("Tell me first.", "Tell the owner first");
    const unconfirmed = [
      pair("Tell me twice.", "Tell the owner first"),
      pair("Tell me first.", "Tell the owner twice"),
      pair("Tell me first.", "Tell the owner first", "close enough"),
      pair("", "Tell the owner first"),
      pair("Tell me first.", ""),
      pair("", "", "added"),
      pair("", "", "dropped"),
      { ruleText: "Tell the owner first", judgment: "added" },
      null,
    ];
    for (const one of unconfirmed)
      expect(read(good, one), JSON.stringify(one)).toMatchObject({
        pairs: [{ ruleText: "Tell the owner first" }],
        unverifiedPairs: 1,
      });
  });

  it("names each sentence of the rule that no pair speaks of", () => {
    expect(
      read(
        pair("Tell me first.", "Tell the owner before posting"),
        pair("Keep it short.", "Keep the notes short."),
      ),
    ).toMatchObject({ uncomparedRuleText: ["Tell the owner first", "Typo fixes need no word"] });
  });

  it("says why no comparison is known, never that there was nothing to compare", () => {
    const unknown = (reason: string) => ({ status: "unknown", reason });
    expect(readRuleComparison(undefined, given)).toEqual(unknown("comparison_missing"));
    expect(read()).toEqual(unknown("comparison_missing"));
    expect(readRuleComparison({ same: true }, given)).toEqual(unknown("comparison_invalid"));
    expect(read(pair("Never said.", "Tell the owner first"))).toEqual(
      unknown("comparison_unverified"),
    );
  });

  it("holds one answer to its bounds and counts what is past them", () => {
    const one = pair("Tell me first.", "Tell the owner first");
    const long = "a".repeat(MAXIMUM_COMPARED_TEXT_CHARACTERS + 1);
    const many = readRuleComparison(
      Array.from({ length: MAXIMUM_COMPARED_PAIRS + 2 }, () => one),
      given,
    );
    expect(many).toMatchObject({ unverifiedPairs: 2 });
    expect(many.status === "compared" && many.pairs).toHaveLength(MAXIMUM_COMPARED_PAIRS);
    expect(
      readRuleComparison([pair(long, "Tell the owner first")], {
        ...given,
        untrustedOwnerText: long,
      }),
    ).toEqual({ status: "unknown", reason: "comparison_unverified" });
  });
});
