import { describe, expect, it } from "vitest";

import {
  agentActivityEventSchemaVersion,
  agentMemoryEventSchemaVersion,
  coordinationEventSchemaVersion,
  eventWriterTooOldMessages,
  heldKnowledgeWriteMessage,
  knowledgeConvergenceEventSchemaVersion,
  knowledgeStoreWriteEventSchemaVersion,
  planLedgerEventSchemaVersion,
  reportStorageEventSchemaVersion,
  supervisionEventSchemaVersion,
  turnRulesCheckedEventSchemaVersion,
  workRecordEventSchemaVersion,
} from "../src/index.js";

describe("what a refused action says when the event writer is too old", () => {
  it.each([
    ["agentMemory", agentMemoryEventSchemaVersion],
    ["conversationNote", coordinationEventSchemaVersion],
    ["knowledgeStore", knowledgeStoreWriteEventSchemaVersion],
    ["knowledgeStoreMigration", knowledgeStoreWriteEventSchemaVersion],
    ["mandateInstallation", supervisionEventSchemaVersion],
    ["mandateRevocation", supervisionEventSchemaVersion],
    ["planLedger", planLedgerEventSchemaVersion],
    ["preflightResolution", supervisionEventSchemaVersion],
    ["reportActivation", reportStorageEventSchemaVersion],
    ["residentKnowledgeWorker", knowledgeConvergenceEventSchemaVersion],
    ["rootAgentHeartbeat", agentActivityEventSchemaVersion],
    ["stableManagedExecution", supervisionEventSchemaVersion],
    ["turnRulesCheck", turnRulesCheckedEventSchemaVersion],
    ["workRecords", workRecordEventSchemaVersion],
  ] as const)("names the version %s needs", (action, version) => {
    expect(eventWriterTooOldMessages[action]).toMatch(new RegExp(`\\bv?${version}\\b`, "u"));
  });

  it("names the store's version and the checkout's own for a held knowledge write", () => {
    const message = heldKnowledgeWriteMessage(17);
    expect(message).toContain(`takes event schema ${knowledgeStoreWriteEventSchemaVersion},`);
    expect(message).toContain("this checkout writes schema 17.");
  });
});
