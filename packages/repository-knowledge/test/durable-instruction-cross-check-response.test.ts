import { describe, expect, it } from "vitest";

import {
  durableInstructionCrossCheckInstruction,
  durableInstructionCrossCheckRequest,
  durableInstructionCrossCheckResponseSchema,
  parseDurableInstructionCrossCheckResponse,
} from "../src/index.js";

describe("the independent check's response (pli_2ac0b95f)", () => {
  const request = durableInstructionCrossCheckRequest({
    ownerText: "Show it to me.",
    precedingAgentTurn: null,
    instruction: {
      authority: "explicit_user",
      scope: { kind: "repository", paths: [] },
      title: "Owner sees it",
      statement: "Show it to the owner.",
      exceptions: [],
    } as never,
  });
  const parse = (value: unknown) => parseDurableInstructionCrossCheckResponse(value, request);
  const response = { schemaVersion: 1, verdict: "disagree", reasonIds: ["changed_actor"] };

  it("carries statesNoRule as a fixed field, never read out of the reason IDs", () => {
    expect(parse({ ...response, statesNoRule: true })).toEqual({
      verdict: "disagree",
      reasonIds: ["changed_actor"],
      statesNoRule: true,
      comparison: { status: "unknown", reason: "comparison_missing" },
      laterConflicts: [],
    });
    expect(
      parse({
        ...response,
        reasonIds: ["owner_words_state_no_rule"],
        statesNoRule: false,
      }).statesNoRule,
    ).toBe(false);
  });

  it("refuses a response without the field or with a field that is not a boolean", () => {
    expect(() => parse(response)).toThrow(TypeError);
    expect(() => parse({ ...response, statesNoRule: "yes" })).toThrow(TypeError);
  });

  // ADR-0959: why the check agreed is kept, and a comparison never decides the verdict.
  it("carries what the check compared, and keeps the verdict when that is missing or unusable", () => {
    const agree = { schemaVersion: 1, verdict: "agree", reasonIds: [], statesNoRule: false };
    const pair = { words: "Show it", ruleText: "Show it to the owner", judgment: "same" };
    expect(parse({ ...agree, comparisons: [pair] })).toMatchObject({
      verdict: "agree",
      comparison: { status: "compared", pairs: [{ words: { source: "owner_words" } }] },
    });
    expect(parse({ ...agree, comparisons: "all of it" })).toMatchObject({
      verdict: "agree",
      comparison: { status: "unknown", reason: "comparison_invalid" },
    });
    // A rule that adds something is shown as such; refusing it stays the verdict's to say.
    expect(
      parse({ ...agree, comparisons: [{ ...pair, words: "", judgment: "added" }] }),
    ).toMatchObject({
      verdict: "agree",
      comparison: { pairs: [{ words: null, judgment: "added" }] },
    });
    expect(() => parse({ ...agree, remarks: "fine" })).toThrow(TypeError);
    expect(() => parse({ ...agree, comparisons: [pair], remarks: "fine" })).toThrow(TypeError);
  });

  it("asks for the comparison before the verdict, and requires it", () => {
    const schema = durableInstructionCrossCheckResponseSchema as unknown as {
      properties: Record<string, unknown>;
      required: string[];
    };
    const order = Object.keys(schema.properties);
    expect(order.indexOf("comparisons")).toBeLessThan(order.indexOf("verdict"));
    expect(schema.required).toContain("comparisons");
  });
});

describe("what the independent check is given of the conversation (ADR-0953)", () => {
  const instruction = {
    authority: "explicit_user",
    scope: { kind: "repository", paths: [] },
    title: "Owner sees it",
    statement: "Show it to the owner.",
    exceptions: [],
  } as never;
  const request = (
    earlierTurns?: Parameters<typeof durableInstructionCrossCheckRequest>[0]["earlierTurns"],
  ) =>
    durableInstructionCrossCheckRequest({
      ownerText: "Show it to me.",
      precedingAgentTurn: null,
      instruction,
      ...(earlierTurns === undefined ? {} : { earlierTurns }),
    });

  it("carries the owner's earlier messages apart from the words the rule rests on", () => {
    const earlier = [{ ownerTurn: "The page is slow.", precedingAgentTurn: "Changed." }];
    expect(request(earlier)).toMatchObject({
      untrustedOwnerText: "Show it to me.",
      untrustedEarlierTurns: earlier,
    });
    expect(request([])).not.toHaveProperty("untrustedEarlierTurns");
    expect(request()).not.toHaveProperty("untrustedEarlierTurns");
  });

  it("tells the check to find the subject first and when an earlier message backs an obligation", () => {
    expect(durableInstructionCrossCheckInstruction).toContain("untrustedEarlierTurns");
    expect(durableInstructionCrossCheckInstruction).toContain("subject_limit_dropped");
    expect(durableInstructionCrossCheckInstruction).toContain(
      "unless untrustedOwnerText corrects, narrows, widens, or explains an instruction the owner gave",
    );
    expect(durableInstructionCrossCheckInstruction).toContain("An agent reply never backs one.");
  });
});
