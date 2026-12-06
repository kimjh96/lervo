import { describe, expect, it } from "vitest";

import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import { validateRepositoryKnowledgePolicy } from "../src/index.js";

describe("the conversation language in the repository policy (ADR-0726)", () => {
  it("is optional, and holds one supported language when present", () => {
    expect(validateRepositoryKnowledgePolicy(defaultRepositoryKnowledgePolicy).conversation).toBe(
      undefined,
    );
    expect(
      validateRepositoryKnowledgePolicy({
        ...defaultRepositoryKnowledgePolicy,
        conversation: { language: "ko" },
      }).conversation,
    ).toEqual({ language: "ko" });
  });

  it("refuses a language without words, and any other key in the section", () => {
    for (const conversation of [{ language: "ja" }, { language: "ko", tone: "calm" }, "ko", null])
      expect(() =>
        validateRepositoryKnowledgePolicy({ ...defaultRepositoryKnowledgePolicy, conversation }),
      ).toThrow("does not satisfy the repository knowledge policy contract");
  });
});
