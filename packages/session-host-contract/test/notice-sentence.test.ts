import { describe, expect, it } from "vitest";

import { MAX_PARAMETER_CHARACTERS, noticeSentence } from "@lervo/session-host-contract";

describe("the sentence a Lervo notice carries", () => {
  it("is the notice's one line of plain text", () => {
    expect(noticeSentence({ waiting: 3, sentence: " 3 messages wait for Sena. " })).toBe(
      "3 messages wait for Sena.",
    );
  });

  it("counts characters as the protocol does, not UTF-16 units", () => {
    const longest = "😀".repeat(MAX_PARAMETER_CHARACTERS);
    expect(noticeSentence({ sentence: longest })).toBe(longest);
    expect(noticeSentence({ sentence: `${longest}a` })).toBeNull();
  });

  it.each([
    ["none", {}],
    ["an empty one", { sentence: "  " }],
    ["a number", { sentence: 3 }],
    ["a flag", { sentence: true }],
    ["a line break", { sentence: "one\ntwo" }],
    ["a line separator", { sentence: "one\u2028two" }],
    ["a control character", { sentence: "one\u001b[31m" }],
    ["a mark that reorders text", { sentence: "one \u202etwo" }],
  ])("is null for %s", (_, parameters) => {
    expect(noticeSentence(parameters)).toBeNull();
  });
});
