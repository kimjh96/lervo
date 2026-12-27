import { describe, expect, it } from "vitest";

import {
  agentActivityEventSchemaVersion,
  eventWriterTooOldMessages,
  knowledgeConvergenceEventSchemaVersion,
  reportStorageEventSchemaVersion,
  supervisionEventSchemaVersion,
} from "../src/index.js";

describe("what a refused action says when the event writer is too old", () => {
  it.each([
    ["mandateInstallation", supervisionEventSchemaVersion],
    ["mandateRevocation", supervisionEventSchemaVersion],
    ["preflightResolution", supervisionEventSchemaVersion],
    ["reportActivation", reportStorageEventSchemaVersion],
    ["residentKnowledgeWorker", knowledgeConvergenceEventSchemaVersion],
    ["rootAgentHeartbeat", agentActivityEventSchemaVersion],
    ["stableManagedExecution", supervisionEventSchemaVersion],
  ] as const)("names the version %s needs", (action, version) => {
    expect(eventWriterTooOldMessages[action]).toMatch(new RegExp(`\\bv?${version}\\b`, "u"));
  });
});
