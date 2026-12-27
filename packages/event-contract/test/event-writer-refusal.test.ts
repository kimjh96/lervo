import { describe, expect, it } from "vitest";

import {
  agentActivityEventSchemaVersion,
  coordinationEventSchemaVersion,
  eventWriterTooOldMessages,
  knowledgeConvergenceEventSchemaVersion,
  reportStorageEventSchemaVersion,
  supervisionEventSchemaVersion,
  workRecordEventSchemaVersion,
} from "../src/index.js";

describe("what a refused action says when the event writer is too old", () => {
  it.each([
    ["conversationNote", coordinationEventSchemaVersion],
    ["mandateInstallation", supervisionEventSchemaVersion],
    ["mandateRevocation", supervisionEventSchemaVersion],
    ["preflightResolution", supervisionEventSchemaVersion],
    ["reportActivation", reportStorageEventSchemaVersion],
    ["residentKnowledgeWorker", knowledgeConvergenceEventSchemaVersion],
    ["rootAgentHeartbeat", agentActivityEventSchemaVersion],
    ["stableManagedExecution", supervisionEventSchemaVersion],
    ["workRecords", workRecordEventSchemaVersion],
  ] as const)("names the version %s needs", (action, version) => {
    expect(eventWriterTooOldMessages[action]).toMatch(new RegExp(`\\bv?${version}\\b`, "u"));
  });
});
