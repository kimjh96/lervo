import { describe, expect, it } from "vitest";

import { MAX_PARAMETER_CHARACTERS, noticeSentence } from "@lervo/session-host-contract";

describe("the sentence a Lervo notice carries", () => {
  it("is the notice's one line of plain text", () => {
    expect(noticeSentence({ waiting: 3, sentence: " 3 messages wait for Sena. " })).toBe(
      "3 messages wait for Sena.",
    );
  });

  it("counts characters as the protocol does, not UTF-16 units", () => {
    const longest = `a${"😀".repeat(MAX_PARAMETER_CHARACTERS - 1)}`;
    expect(noticeSentence({ sentence: longest })).toBe(longest);
    expect(noticeSentence({ sentence: `${longest}a` })).toBeNull();
  });

  it("counts the space around it, which the session host counts too", () => {
    const longest = "a".repeat(MAX_PARAMETER_CHARACTERS);
    expect(noticeSentence({ sentence: `${longest} ` })).toBeNull();
    expect(noticeSentence({ sentence: ` ${longest}` })).toBeNull();
  });

  it.each(["3 messages wait for Sena.", "메시지 3개가 기다립니다.", "Done 👩‍💻"])(
    "keeps %s",
    (sentence) => {
      expect(noticeSentence({ sentence })).toBe(sentence);
    },
  );

  it.each([
    ["none", {}],
    ["an empty one", { sentence: "  " }],
    ["a number", { sentence: 3 }],
    ["a flag", { sentence: true }],
    ["a line break", { sentence: "one\ntwo" }],
    ["a line separator", { sentence: "one\u2028two" }],
    ["a control character", { sentence: "one\u001b[31m" }],
    ["half of a surrogate pair", { sentence: "cut \ud83d" }],
    ["an override that reorders text", { sentence: "one \u202etwo" }],
    ["an isolate that reorders text", { sentence: "one \u2066two" }],
    ["a left-to-right mark", { sentence: "one \u200etwo" }],
    ["a right-to-left mark", { sentence: "one \u200ftwo" }],
    ["an Arabic letter mark", { sentence: "one \u061ctwo" }],
    ["a zero-width space alone", { sentence: "\u200b" }],
    ["a word joiner alone", { sentence: "\u2060" }],
    ["a soft hyphen alone", { sentence: "\u00ad" }],
    ["a Hangul filler alone", { sentence: "\u3164" }],
    ["a Braille blank alone", { sentence: "\u2800" }],
  ])("is null for %s", (_, parameters) => {
    expect(noticeSentence(parameters)).toBeNull();
  });
});
