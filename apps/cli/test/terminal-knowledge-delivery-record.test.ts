// What the delivery recorder does when the event store refuses a delivery (ADR-0855): a store
// another writer holds is said and not waited for again, and any other failure is the caller's.
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  knowledgeDeliveryRecorder,
  type TerminalDeliveryRecord,
} from "../src/terminal-knowledge-delivery-record.js";
import { pathRule, repository } from "./knowledge-delivery-fixture.js";

afterEach(() => vi.restoreAllMocks());

const SQLITE_BUSY = 5;
const SQLITE_FULL = 13;

/** Records two deliveries of one answer into a store whose every append fails with `errcode`. */
async function recordTwice(errcode: number) {
  const root = await repository(29);
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const rules = await readDeliverableKnowledgeRules(storage, root);
    const append = vi.spyOn(storage.events, "append").mockImplementation(() => {
      throw Object.assign(new Error("refused"), { errcode });
    });
    const unrecorded = vi.fn();
    const record = knowledgeDeliveryRecorder(
      storage,
      rules,
      {
        evidenceRoot: root,
        provider: "claude",
        providerSessionId: "session-1",
        agentId: null,
        occasion: "call",
        now: new Date("2026-12-01T09:00:00.000Z"),
      },
      () => true,
      unrecorded,
    );
    const delivery = {
      session: {},
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [pathRule],
      loadedRuleIds: [pathRule],
      omittedRules: [],
      outputCharacters: 10,
    } as unknown as TerminalDeliveryRecord;
    const failure = await record(delivery)
      .then(() => record(delivery))
      .then(
        () => null,
        (error: unknown) => error,
      );
    return { failure, appends: append.mock.calls.length, told: unrecorded.mock.calls.length };
  } finally {
    await storage.close();
  }
}

describe("a delivery the event store refuses", () => {
  it("is told once and not tried again in the same answer while another writer holds the store", async () => {
    expect(await recordTwice(SQLITE_BUSY)).toEqual({ failure: null, appends: 1, told: 1 });
  });

  it("fails the answer for any other reason, and is not told as a busy store", async () => {
    expect(await recordTwice(SQLITE_FULL)).toEqual({
      failure: expect.objectContaining({ errcode: SQLITE_FULL }),
      appends: 1,
      told: 0,
    });
  });
});
