import type { EventEnvelope } from "@lervo/schemas";
import { describe, expect, it, vi } from "vitest";

import { terminalProviderSessionDigest } from "../src/terminal-event-coordinates.js";
import { summarizeWorkspaceTurns } from "../src/turn-summary-service.js";

const records: EventEnvelope[] = [];

vi.mock("../src/workspace-launch-service.js", () => ({
  locateWorkspaceSession: async () => ({
    previous: { provider: "claude", sessionId: "session-one" },
    repositoryRoot: "/nonexistent/turn-summary-workspace",
  }),
}));

// The project's events are these records; the knowledge store records no deliveries.
vi.mock("@lervo/project-storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openKnowledgeStoreStorage: async () => {
    throw new Error("no knowledge store");
  },
  openProjectStorage: async () => ({
    events: {
      list: (query: { types: readonly string[]; afterSeq?: number; limit: number }) =>
        records
          .filter((event) => query.types.includes(event.type) && event.seq > (query.afterSeq ?? 0))
          .slice(0, query.limit),
    },
    close: async () => {},
  }),
}));

function event(seq: number, type: string, atMs: number, payload: Record<string, unknown>) {
  return {
    seq,
    eventId: `evt_${seq.toString().padStart(8, "0")}`,
    type,
    occurredAt: new Date(atMs).toISOString(),
    payload,
  } as unknown as EventEnvelope;
}

describe("turn summaries of a workspace's session", () => {
  it("reads the usage after a context reached through the previous turn's end", async () => {
    const digest = terminalProviderSessionDigest("claude", "session-one");
    records.push(
      event(1, "terminal.context.prepared", 12_000, {
        providerSessionDigest: digest,
        workstreamRevision: 4,
      }),
      event(2, "resource.usage.recorded", 13_000, {
        hostedSession: { provider: "claude", providerSessionDigest: digest },
        usage: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 50 },
        costUsd: 0.25,
      }),
    );
    // A prompt the timeline does not show started the turn 8 s before its visible message.
    const { turns } = await summarizeWorkspaceTurns({
      workspaceId: "wsp_one",
      turns: [{ startedAtMs: 20_000, endedAtMs: 30_000, previousEndedAtMs: 11_000 }],
    });
    expect(turns[0]?.given.workstreamRevision).toBe(4);
    expect(turns[0]?.usage?.costUsd).toBeCloseTo(0.25);
  });
});
