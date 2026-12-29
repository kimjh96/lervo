import { describe, expect, it } from "vitest";

import {
  durableInstructionCrossCheckInstruction,
  durableInstructionCrossCheckRequest,
  durableInstructionCrossCheckResponseSchema,
  parseDurableInstructionCrossCheckResponse,
} from "../src/index.js";

const path = "docs/instructions/generated/rule_0123456789abcdef01234567.md";
const request = durableInstructionCrossCheckRequest({
  ownerText: "Always push on Fridays.",
  precedingAgentTurn: null,
  laterRules: [{ path, text: "# No Friday pushes\n\nNever push\non Fridays." }],
  instruction: {
    authority: "explicit_user",
    scope: { kind: "repository", paths: [] },
    title: "Friday pushes",
    statement: "Always push on Fridays.",
    exceptions: [],
  } as never,
});
const refusal = {
  schemaVersion: 1,
  verdict: "disagree",
  reasonIds: ["later_owner_words_conflict"],
  statesNoRule: false,
};
const named = (laterConflicts: unknown) =>
  parseDurableInstructionCrossCheckResponse({ ...refusal, laterConflicts }, request);
const conflict = {
  path,
  laterText: "Never push on Fridays.",
  ruleText: "Always push on Fridays.",
};

describe("the later rule the independent check names (ADR-1084)", () => {
  it("keeps the rule and both texts, whatever the white space", () => {
    expect(named([conflict]).laterConflicts).toEqual([conflict]);
  });

  it("drops a rule the check was not given", () => {
    expect(named([{ ...conflict, path: "docs/other.md" }]).laterConflicts).toEqual([]);
  });

  it("keeps the rule without a quote that does not stand in the text it names", () => {
    expect(
      named([{ path, laterText: "Never deploy.", ruleText: conflict.laterText }]).laterConflicts,
    ).toEqual([{ path, laterText: null, ruleText: null }]);
    expect(named([{ path, laterText: "", ruleText: 1 }]).laterConflicts).toEqual([
      { path, laterText: null, ruleText: null },
    ]);
  });

  it.each([[undefined], ["the Friday rule"], [[null]], [[]]])(
    "keeps the verdict and names none for %j",
    (value) => {
      expect(named(value)).toMatchObject({
        verdict: "disagree",
        reasonIds: ["later_owner_words_conflict"],
        laterConflicts: [],
      });
    },
  );

  it("is asked for after the verdict, and required", () => {
    const { properties, required } = durableInstructionCrossCheckResponseSchema;
    const order = Object.keys(properties);
    expect(order.indexOf("laterConflicts")).toBeGreaterThan(order.indexOf("verdict"));
    expect(required).toContain("laterConflicts");
    expect(durableInstructionCrossCheckInstruction).toContain("in laterConflicts");
  });
});
