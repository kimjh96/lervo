// ADR-0852, section 5: what each `lervo knowledge query` run came to.
import { describe, expect, it } from "vitest";

import {
  failedQueryOutcome,
  retrievalOutcome,
  turnQueryRuns,
} from "../src/knowledge-query-answered.js";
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

describe("whether a turn ran a query", () => {
  const context = { eventId: "evt_context", runId: "run_a", seq: 10 };
  /** A store whose run holds `runs` query records after the context, each naming `contextEventId`. */
  function storage(writer: number, runs: { contextEventId: string | null }[]) {
    const asked: unknown[] = [];
    return {
      asked,
      store: {
        writableEventSchemaVersion: writer,
        events: {
          list: (query: { limit?: number }) => {
            asked.push(query);
            return runs.slice(0, query.limit).map((payload) => ({ payload }));
          },
        },
      } as unknown as Parameters<typeof turnQueryRuns>[0],
    };
  }

  it("finds a run that names the turn's prepared context, and only in that run after it", () => {
    const { store, asked } = storage(28, [
      { contextEventId: "evt_other" },
      { contextEventId: "evt_context" },
    ]);
    expect(turnQueryRuns(store, context)).toBe("ran");
    expect(asked).toEqual([
      { runId: "run_a", afterSeq: 10, types: ["knowledge.query.answered"], limit: 1000 },
    ]);
    expect(turnQueryRuns(storage(28, [{ contextEventId: "evt_other" }]).store, context)).toBe(
      "none",
    );
    expect(turnQueryRuns(storage(28, []).store, context)).toBe("none");
  });

  it("keeps the runs unknown below the writer that records them, and past the bound", () => {
    expect(turnQueryRuns(storage(27, [{ contextEventId: "evt_context" }]).store, context)).toBe(
      "unknown",
    );
    const full = Array.from({ length: 1000 }, () => ({ contextEventId: "evt_other" }));
    expect(turnQueryRuns(storage(28, full).store, context)).toBe("unknown");
  });
});
