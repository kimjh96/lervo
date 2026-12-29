import * as knowledge from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNoCapabilityProviderJsonRunner } from "../src/index.js";
import * as processHost from "../src/process-host.js";
import { strategyFor } from "./provider-strategies.js";

// The runner refuses a system prompt it cannot send before it starts the provider, so an
// instruction that grows past its bound fails every call that uses it; each one is offered here.
const instructions = Object.entries(knowledge).filter(
  (entry): entry is [string, string] =>
    /Instruction$/u.test(entry[0]) && typeof entry[1] === "string",
);

const runnerFor = (systemPrompt: string) =>
  createNoCapabilityProviderJsonRunner({ strategy: strategyFor("claude"), systemPrompt });

beforeEach(() => {
  vi.spyOn(processHost, "runProcess").mockImplementation(async () => ({
    status: "completed",
    exitCode: 0,
    stderr: "",
    stdout: "1.2.3",
  }));
});
afterEach(() => vi.restoreAllMocks());

describe("provider system prompts", () => {
  it("finds the instructions it offers", () => {
    expect(instructions.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "instructionCaptureAssessmentInstruction",
        "durableInstructionCrossCheckInstruction",
      ]),
    );
  });

  it("refuses a system prompt one character too long", async () => {
    await expect(runnerFor("x".repeat(8_193))).rejects.toMatchObject({
      code: "knowledge_compile_failed",
    });
  });

  it("bounds a shared context apart from the instruction, which it never stands without", async () => {
    const shared = (sharedContext: string, systemPrompt?: string) =>
      createNoCapabilityProviderJsonRunner({
        strategy: strategyFor("claude"),
        sharedContext,
        ...(systemPrompt === undefined ? {} : { systemPrompt }),
      });
    await expect(shared("x".repeat(32_768), "Review.")).resolves.toBeDefined();
    for (const refused of [
      shared("x".repeat(32_769), "Review."),
      shared("", "Review."),
      shared("The rules."),
    ])
      await expect(refused).rejects.toMatchObject({ code: "knowledge_compile_failed" });
  });

  it.each(instructions)("the no-tool runner accepts %s", async (_name, instruction) => {
    await expect(runnerFor(instruction)).resolves.toBeDefined();
  });
});
