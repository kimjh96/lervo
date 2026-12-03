import { describe, expect, it } from "vitest";

import { instructionLines } from "../src/room-context.js";

describe("an agent's instructions in its room block (pli_052e709f)", () => {
  it("never shows a role default as the owner's words", () => {
    const text = instructionLines([
      { kind: "persona", text: "Juno는 차분하고 짧게 말해.", fromRole: false },
      { kind: "habit", text: "Answer the owner in plain Korean.", fromRole: true },
    ])!;
    const [owners, defaults] = text.split("Your role's default instructions");
    expect(owners).toContain("in the owner's own words");
    expect(owners).toContain("(persona) Juno는 차분하고 짧게 말해.");
    expect(owners).not.toContain("plain Korean");
    expect(defaults).toContain("(habit) Answer the owner in plain Korean.");
  });

  it("names only the role's defaults while the owner has given none", () => {
    const text = instructionLines([{ kind: "habit", text: "Answer in Korean.", fromRole: true }])!;
    expect(text).not.toContain("owner's own words");
    expect(text).toMatch(/^Your role's default instructions/u);
    expect(instructionLines([])).toBeNull();
    expect(instructionLines(undefined)).toBeNull();
  });
});
