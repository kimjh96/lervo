import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { afterEach, expect, it, vi } from "vitest";

import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { repository } from "./knowledge-delivery-fixture.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Whether a `list` call pages through the whole ledger from its first event. */
const replaysLedger = (options: Parameters<SQLiteEventStore["list"]>[0]) =>
  (options?.afterSeq ?? 0) === 0 &&
  (options?.limit ?? 0) > 1 &&
  (options?.types as readonly string[] | undefined)?.includes("knowledge.version.published") ===
    true;

// A tool hook's knowledge delivery folded the whole knowledge ledger for the empty-host check, for
// the rules, again for the session's memory and its rules, and before each record it wrote
// (pli_2936fbd1). Each fold replays every ledger event from the start, so its cost grows with the
// store. One fold per delivery is enough: a record it writes is no ledger event, and a ledger
// event that arrives meanwhile is still found before the next read uses the fold.
it("replays the knowledge ledger once per delivery", async () => {
  const root = await repository();
  const list = vi.spyOn(SQLiteEventStore.prototype, "list");
  const answer = await deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: "session-ledger-reads",
    calls: [{ kind: "read", paths: ["apps/a.ts"] }],
    characterLimit: 6000,
    occasion: "toolu_ledger_reads",
    agentId: null,
    now: new Date("2026-12-06T08:00:00.000Z"),
  });
  expect(answer.decision).toBe("context");
  expect(list.mock.calls.filter(([options]) => replaysLedger(options))).toHaveLength(1);
});
