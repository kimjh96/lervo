import { describe, expect, it } from "vitest";

import {
  effectiveAgentInstructions,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  roleDefaultTexts,
  type AgentInstruction,
} from "../src/index.js";

const ROLE = {
  name: "Core Engineer",
  description: "Builds the Lervo core and CLI, with the full checks before every push.",
};
const owner = (kind: AgentInstruction["kind"], text: string): AgentInstruction => ({
  instructionId: "ain_000000000000000000000000",
  kind,
  text,
  source: { via: "app", messageIds: ["msg_owner_1"], saidAt: "2026-12-04T00:00:00.000Z" },
  addedAt: "2026-12-04T00:00:00.000Z",
});

describe("an agent's role default instructions (pli_052e709f)", () => {
  it("gives a persona from the role and the owner's register, marked as the role's", () => {
    expect(roleDefaultTexts(ROLE)).toEqual([
      {
        kind: "persona",
        text: "You are the Core Engineer. Builds the Lervo core and CLI, with the full checks before every push.",
      },
      { kind: "habit", text: expect.stringContaining("해요체") },
    ]);
    expect(effectiveAgentInstructions(undefined, ROLE).map((item) => item.fromRole)).toEqual([
      true,
      true,
    ]);
    // A role without a name or description still gives the register.
    expect(roleDefaultTexts({}).map((item) => item.kind)).toEqual(["habit"]);
  });

  it("lets the owner's instruction of a kind replace the role's, and never drops the owner's", () => {
    const persona = owner("persona", "Juno는 차분하고 짧게 말해.");
    expect(effectiveAgentInstructions([persona], ROLE)).toEqual([
      { kind: "persona", text: persona.text, fromRole: false },
      { kind: "habit", text: expect.stringContaining("해요체"), fromRole: true },
    ]);
    // When the owner's instructions fill the budget, no default is added.
    const full = owner("focus", "가".repeat(MAXIMUM_AGENT_INSTRUCTION_BYTES / 3));
    expect(effectiveAgentInstructions([full], ROLE)).toEqual([
      { kind: "focus", text: full.text, fromRole: false },
    ]);
  });
});
