import { describe, expect, it } from "vitest";

import {
  durableInstructionCrossCheckInstruction,
  durableInstructionCrossCheckRequest,
  parseDurableInstructionCrossCheckResponse,
} from "../src/index.js";

describe("the independent check's response (pli_2ac0b95f)", () => {
  const response = { schemaVersion: 1, verdict: "disagree", reasonIds: ["changed_actor"] };

  it("carries statesNoRule as a fixed field, never read out of the reason IDs", () => {
    expect(parseDurableInstructionCrossCheckResponse({ ...response, statesNoRule: true })).toEqual({
      verdict: "disagree",
      reasonIds: ["changed_actor"],
      statesNoRule: true,
    });
    expect(
      parseDurableInstructionCrossCheckResponse({
        ...response,
        reasonIds: ["owner_words_state_no_rule"],
        statesNoRule: false,
      }).statesNoRule,
    ).toBe(false);
  });

  it("refuses a response without the field or with a field that is not a boolean", () => {
    expect(() => parseDurableInstructionCrossCheckResponse(response)).toThrow(TypeError);
    expect(() =>
      parseDurableInstructionCrossCheckResponse({ ...response, statesNoRule: "yes" }),
    ).toThrow(TypeError);
  });
});

describe("what the independent check is given of the conversation (ADR-0951)", () => {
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
