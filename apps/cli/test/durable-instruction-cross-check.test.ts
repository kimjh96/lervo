import { expect, it, vi } from "vitest";

import { DEFAULT_MODEL_SELECTION } from "@lervo/execution-contract";

const opened = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const requested = vi.hoisted(() => [] as unknown[]);
const REQUEST = vi.hoisted(() => ({ kind: "the request" }));
const ANSWER = vi.hoisted(() => ({ kind: "the answer" }));
const read = vi.hoisted(() => [] as unknown[][]);
vi.mock("@lervo/repository-knowledge-compiler", async (load) => ({
  ...(await load<typeof import("@lervo/repository-knowledge-compiler")>()),
  createNoCapabilityProviderJsonRunner: async (options: Record<string, unknown>) => {
    opened.push(options);
    return { resolve: async () => ANSWER };
  },
}));
vi.mock("@lervo/repository-knowledge", async (load) => ({
  ...(await load<typeof import("@lervo/repository-knowledge")>()),
  durableInstructionCrossCheckRequest: (input: unknown) => {
    requested.push(input);
    return REQUEST;
  },
  parseDurableInstructionCrossCheckResponse: (...given: unknown[]) => {
    read.push(given);
    return { verdict: "agree" };
  },
}));

const { crossCheckDurableInstruction } = await import("../src/durable-instruction-cross-check.js");

it("runs the fidelity check on the review route for its provider (ADR-0612)", async () => {
  await crossCheckDurableInstruction({
    provider: "claude",
    ownerText: "Use Korean for owner-facing responses.",
    instruction: {} as never,
    readSelection: async () => ({
      ...DEFAULT_MODEL_SELECTION,
      revision: 1,
      roles: { review: [{ provider: "claude", model: "claude-opus-5-5", reasoningEffort: null }] },
    }),
  });
  expect(opened[0]).toMatchObject({
    strategy: expect.objectContaining({ provider: "claude" }),
    model: "claude-opus-5-5",
  });
  // A route without an effort leaves it to the provider: no review floor (ADR-0723).
  expect(opened[0]).not.toHaveProperty("reasoningEffort");
});

it("asks the check with everything it was given about the owner's words (ADR-0953)", async () => {
  const about = {
    ownerText: "Show it to me before you call it done.",
    precedingAgentTurn: "The report page is fast now.",
    earlierTurns: [
      { ownerTurn: "The report page is still slow.", precedingAgentTurn: "I changed it." },
    ],
    ownerQuotes: ["Show it to me before you call it done."],
    ownerTextOmitted: true,
    replaces: [{ ruleId: "rule_replaced" }],
    laterRules: [{ ruleId: "rule_later" }],
    citedSections: [{ path: "docs/a.md" }],
    corrects: { ruleId: "rule_corrected" },
    instruction: { title: "The owner sees report page work first" },
  };
  await crossCheckDurableInstruction({
    provider: "claude",
    readSelection: async () => DEFAULT_MODEL_SELECTION,
    ...(about as never as Omit<Parameters<typeof crossCheckDurableInstruction>[0], "provider">),
  });
  expect(requested.at(-1)).toEqual(about);
});

it("reads the answer against the request it answers (ADR-0959)", async () => {
  read.length = 0;
  await crossCheckDurableInstruction({
    provider: "claude",
    ownerText: "Use Korean for owner-facing responses.",
    instruction: {} as never,
    readSelection: async () => ({ ...DEFAULT_MODEL_SELECTION, revision: 1 }),
  });
  expect(read).toEqual([[ANSWER, REQUEST]]);
});
