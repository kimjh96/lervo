// ADR-0852, section 5: what each `lervo knowledge query` run came to.
import { describe, expect, it } from "vitest";

import { failedQueryOutcome, retrievalOutcome } from "../src/knowledge-query-answered.js";
import type { KnowledgeQueryRetrieval } from "../src/knowledge-query-retrieval.js";

const completed = (hits: number) =>
  ({
    status: "completed",
    result: { hits: Array.from({ length: hits }, (_, index) => ({ index })) },
  }) as unknown as KnowledgeQueryRetrieval;

describe("a query run's outcome", () => {
  it("counts the sources an answered run returned, and names a run that returned none", () => {
    expect(retrievalOutcome(completed(3))).toEqual({
      outcome: "answered",
      sourceCount: 3,
      failureCode: null,
    });
    expect(retrievalOutcome(completed(0))).toEqual({
      outcome: "no_sources",
      sourceCount: 0,
      failureCode: null,
    });
  });

  it("keeps a run out of budget apart from a run that stopped for another reason", () => {
    expect(
      retrievalOutcome({
        status: "unavailable",
        reasonCode: "context_budget_exceeded",
        reason: "",
      }),
    ).toEqual({ outcome: "context_budget_exceeded", sourceCount: 0, failureCode: null });
    expect(
      retrievalOutcome({ status: "unavailable", reasonCode: "knowledge_write_busy", reason: "" }),
    ).toEqual({ outcome: "failed", sourceCount: 0, failureCode: "knowledge_write_busy" });
  });

  it("records a failure by its own code, made recordable without merging codes", () => {
    const coded = (code: string) => Object.assign(new Error("failed"), { code });
    expect(failedQueryOutcome(coded("knowledge_store_locked")).failureCode).toBe(
      "knowledge_store_locked",
    );
    expect(failedQueryOutcome(coded("ENOENT")).failureCode).toBe("enoent");
    expect(failedQueryOutcome(coded("42-busy")).failureCode).toBe("code_42_busy");
    expect(failedQueryOutcome(new Error("no code")).failureCode).toBe("command_failed");
  });
});
