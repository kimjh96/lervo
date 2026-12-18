import { ContextQualityError } from "@lervo/context";
import { RepositoryKnowledgeError, type KnowledgeQueryResult } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { knowledgeQueryRetrieval } from "../src/knowledge-query-retrieval.js";

describe("the knowledge query's retrieval outcome", () => {
  it("passes a prepared result through as completed", async () => {
    const result = { hits: [] } as unknown as KnowledgeQueryResult;
    await expect(knowledgeQueryRetrieval(async () => result)).resolves.toEqual({
      status: "completed",
      result,
    });
  });

  it("names a retrieval that ran out of its budget with its code and the next step", async () => {
    await expect(
      knowledgeQueryRetrieval(async () => {
        throw new ContextQualityError("context_budget_exceeded");
      }),
    ).resolves.toEqual({
      status: "unavailable",
      reasonCode: "context_budget_exceeded",
      reason:
        "Retrieval did not fit its preparation time or host capacity, as happens on a busy host. Run the query again for the recommendations.",
    });
  });

  it("lets a context-quality contract violation fail the whole query", async () => {
    await expect(
      knowledgeQueryRetrieval(async () => {
        throw new ContextQualityError("context_contract_invalid");
      }),
    ).rejects.toMatchObject({ code: "context_contract_invalid" });
  });

  it("keeps a repository knowledge failure's code and message", async () => {
    await expect(
      knowledgeQueryRetrieval(async () => {
        throw new RepositoryKnowledgeError("source_bytes_changed", "docs/a.md changed while read.");
      }),
    ).resolves.toEqual({
      status: "unavailable",
      reasonCode: "source_bytes_changed",
      reason: "docs/a.md changed while read.",
    });
  });

  it("lets a failure without a fixed code fail the whole query", async () => {
    await expect(
      knowledgeQueryRetrieval(async () => {
        throw new Error("disk unreadable");
      }),
    ).rejects.toThrow("disk unreadable");
  });
});
