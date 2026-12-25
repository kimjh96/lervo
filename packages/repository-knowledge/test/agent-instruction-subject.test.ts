import { describe, expect, it } from "vitest";

import {
  agentInstructionSubject,
  instructionBrokenByMessage,
  sha256,
  TURN_PROMISE_REQUIREMENT_ID,
  turnSubjectSource,
} from "../src/index.js";

const given = {
  agentId: "agt_noel",
  displayName: "Noel",
  instructionId: "ain_1",
  kind: "habit",
  text: "인용은 원문 그대로 옮겨요.",
};

describe("an agent's own instruction as a judged subject (ADR-0852, section 3)", () => {
  it("carries the owner's words as written, whose they are, and its own text's hash", () => {
    const subject = agentInstructionSubject(given);
    expect(subject.ruleId).toBe("agent_instruction:agt_noel:ain_1");
    expect(subject.text.split("\n").slice(0, 3)).toEqual([
      "# Instruction for the agent Noel alone (habit; given by the owner)",
      "",
      given.text,
    ]);
    expect(subject.contentHash).toBe(sha256(subject.text));
  });

  it("names a default by its kind and words, and never as the owner's", () => {
    const byDefault = (kind: string, text: string) =>
      agentInstructionSubject({ ...given, instructionId: null, kind, text });
    const persona = byDefault("persona", "You are the Core Engineer.");
    expect(persona.ruleId).toMatch(/^agent_instruction:agt_noel:default_persona_[a-f0-9]{12}$/u);
    expect(persona.text).toContain("a default of its role or repository, not the owner's words");
    expect(persona.text).not.toContain("given by the owner");
    // Either part alone makes another default.
    expect(byDefault("persona", "You are the Reviewer.").ruleId).not.toBe(persona.ruleId);
    expect(byDefault("focus", "You are the Core Engineer.").ruleId).not.toBe(persona.ruleId);
  });

  it("tells what gave a subject from its ID", () => {
    const source = (instructionId: string | null) =>
      turnSubjectSource(agentInstructionSubject({ ...given, instructionId }).ruleId);
    expect(source("ain_1")).toEqual({
      source: "agent_instruction",
      agentId: "agt_noel",
      instructionId: "ain_1",
      byDefault: false,
    });
    expect(source(null)).toMatchObject({ agentId: "agt_noel", byDefault: true });
    expect(turnSubjectSource("rule_c57d")).toEqual({ source: "owner_rule" });
    expect(turnSubjectSource(TURN_PROMISE_REQUIREMENT_ID)).toEqual({
      source: "lervo_requirement",
    });
  });

  it("is broken by words already shown only in a message", () => {
    const { ruleId } = agentInstructionSubject(given);
    expect(instructionBrokenByMessage({ ruleId, kind: "message" })).toBe(true);
    expect(instructionBrokenByMessage({ ruleId, kind: "action" })).toBe(false);
    expect(instructionBrokenByMessage({ ruleId, kind: "record" })).toBe(false);
    expect(instructionBrokenByMessage({ ruleId: "rule_c57d", kind: "message" })).toBe(false);
  });
});
