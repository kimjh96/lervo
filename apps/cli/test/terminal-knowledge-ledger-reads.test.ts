import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { acknowledgeKnowledge } from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it, vi } from "vitest";

import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { repository } from "./knowledge-delivery-fixture.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Whether a `list` call reads knowledge ledger events. */
const readsLedger = (options: Parameters<SQLiteEventStore["list"]>[0]) =>
  (options?.types as readonly string[] | undefined)?.includes("knowledge.version.published") ===
  true;

/** A store whose ledger holds `count` events, so a replay of it is a cost a test can see. */
async function ledgerOf(root: string, count: number): Promise<void> {
  const storage = await openKnowledgeStoreStorage(root);
  for (let session = 1; session <= count; session += 1)
    acknowledgeKnowledge(storage, {
      sessionDigest: `sha256:${session.toString(16).padStart(64, "0")}`,
      agentId: `agt_${"a".repeat(24)}`,
      version: 0,
      appliedRuleIds: [],
      checkoutRuleSetDigest: `sha256:${"c".repeat(64)}`,
      now: new Date("2026-12-06T07:00:00.000Z"),
    });
  await storage.close();
}

// A tool hook's knowledge delivery folded the whole knowledge ledger for the empty-host check, for
// the rules, again for the session's memory and its rules, and before each record it wrote
// (pli_2936fbd1). Each fold replays every ledger event from the start, so its cost grows with the
// store. One fold per delivery is enough: a record it writes is no ledger event, and a later read
// lists only the event its fold ends at and any after it (pli_1592bd40).
it("replays the knowledge ledger once per delivery", async () => {
  const root = await repository();
  const events = 40;
  await ledgerOf(root, events);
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
  const reads = list.mock.calls.flatMap(([options], index) =>
    readsLedger(options) ? [list.mock.results[index]!.value as readonly unknown[]] : [],
  );
  const rows = reads.reduce((sum, page) => sum + page.length, 0);
  // One replay lists every event; each later read lists at most the event its fold ends at.
  expect(rows).toBeGreaterThanOrEqual(events);
  expect(rows).toBeLessThanOrEqual(events + reads.length - 1);
});
