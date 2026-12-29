import { agentMemoryRemarked, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { agentMemoryCanonKey } from "../src/agent-memory-canon-state.js";
import { awakeAgentMemoryLesson } from "../src/agent-memory-offers.js";

const WRITTEN = "2026-12-01T10:00:00.000Z";
const LATER = "2026-12-02T10:00:00.000Z";
const LAST = "2026-12-03T10:00:00.000Z";

const entry: AgentMemoryEntry = {
  schemaVersion: 1,
  agentId: `agt_${"a".repeat(24)}`,
  workspaceId: null,
  subject: "cache/order",
  kind: "decision",
  text: "The oldest entry goes first. Copy the entries before a loop drops them.",
  scope: { paths: ["src/cache.ts"], actions: [] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: WRITTEN,
};
const outdatedParts = [
  {
    words: "The oldest entry goes first.",
    shown: { in: "src/cache.ts", quote: "return entries.pop();" },
    at: LATER,
  },
];
const stored = (value: AgentMemoryEntry) => ({
  itemId: `memory_${"1".repeat(24)}`,
  contentHash: `sha256:${"1".repeat(64)}`,
  version: 1,
  entry: value,
});

describe("a version Lervo records to mark an entry (ADR-1087)", () => {
  const marked = agentMemoryRemarked(entry, { outdatedParts }, LATER);

  it("keeps when the words were written, over any number of marks", () => {
    expect(marked).toMatchObject({ text: entry.text, recordedAt: LATER, writtenAt: WRITTEN });
    expect(agentMemoryRemarked(marked, { dormant: null }, LAST)).toMatchObject({
      recordedAt: LAST,
      writtenAt: WRITTEN,
      outdatedParts,
    });
  });

  it("asks no owner rule about the entry again", () => {
    expect(agentMemoryCanonKey(stored(marked))).toBe(agentMemoryCanonKey(stored(entry)));
    expect(agentMemoryCanonKey(stored({ ...marked, text: "Another." }))).not.toBe(
      agentMemoryCanonKey(stored(marked)),
    );
  });

  it("holds a lesson with outdated words back from the team", () => {
    expect(awakeAgentMemoryLesson(stored(entry))).toBe(true);
    expect(awakeAgentMemoryLesson(stored(marked))).toBe(false);
  });
});
