import { describe, expect, it } from "vitest";

import {
  durableInstructionSameWordsRequest,
  MAXIMUM_SAME_WORDS_RULES,
  parseDurableInstructionSameWordsResponse,
  type SameWordsRule,
} from "../src/index.js";

const rule = (title: string, scopePaths: string[] = []): SameWordsRule => ({
  title,
  statement: `${title}.`,
  exceptions: [],
  scopePaths,
});
const answer = (value: Record<string, unknown>) => ({
  schemaVersion: 1,
  nearest: null,
  missing: [],
  alreadyStated: false,
  ...value,
});

describe("the same-words check contract (ADR-0979)", () => {
  it("shows each stored rule by its place, with where it applies", () => {
    const request = durableInstructionSameWordsRequest({
      proposed: rule("Limit screen tests to one minute"),
      stored: [rule("End screen tests after a minute", ["apps/web"]), rule("Write in English")],
    });

    expect(request).toMatchObject({
      proposedRule: { title: "Limit screen tests to one minute", scopePaths: [] },
      storedRules: [
        { reference: "s1", title: "End screen tests after a minute", scopePaths: ["apps/web"] },
        { reference: "s2", title: "Write in English" },
      ],
    });
  });

  it("refuses a request with no stored rule, or more than one request shows", () => {
    const proposed = rule("One");
    const many = Array.from({ length: MAXIMUM_SAME_WORDS_RULES + 1 }, () => rule("Other"));

    expect(() => durableInstructionSameWordsRequest({ proposed, stored: [] })).toThrow(TypeError);
    expect(() => durableInstructionSameWordsRequest({ proposed, stored: many })).toThrow(TypeError);
  });

  it("gives the place of the rule that states it, and null when a part is missing", () => {
    const stated = answer({ nearest: "s2", alreadyStated: true });
    const partial = answer({ nearest: "s2", missing: ["one minute"] });

    expect(parseDurableInstructionSameWordsResponse(stated, 2)).toBe(1);
    expect(parseDurableInstructionSameWordsResponse(partial, 2)).toBeNull();
    expect(parseDurableInstructionSameWordsResponse(answer({}), 2)).toBeNull();
  });

  it.each([
    ["names a rule it was not shown", answer({ nearest: "s3", alreadyStated: true })],
    ["is stated by no rule", answer({ alreadyStated: true })],
    [
      "is stated with a part missing",
      answer({ nearest: "s1", missing: ["a"], alreadyStated: true }),
    ],
    ["gives no verdict", { schemaVersion: 1, nearest: null, missing: [] }],
    ["is no object", null],
  ])("throws for an answer that %s", (_, value) => {
    expect(() => parseDurableInstructionSameWordsResponse(value, 2)).toThrow(TypeError);
  });
});
