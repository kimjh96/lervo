// The turn.summary entrypoint against fake stores: the span it reads and the session-start reach it
// derives from the asked windows. Adapted from Orin's review reproduction of PR #1684.
import type { EventEnvelope } from "@lervo/schemas";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const WORKSPACE = "wks_turn_summary_entry";

/** An in-memory event store that answers `list` and `latestSeq` as the sqlite store does. */
function store() {
  const events: EventEnvelope[] = [];
  return {
    append(runId: string, type: string, atMs: number, payload: Record<string, unknown> = {}) {
      const seq = events.length + 1;
      const event = {
        seq,
        eventId: `evt_${String(seq).padStart(8, "0")}`,
        runId,
        type,
        occurredAt: new Date(atMs).toISOString(),
        payload,
      } as unknown as EventEnvelope;
      events.push(event);
      return event;
    },
    reader: {
      latestSeq: () => events.length,
      list(options: {
        runId?: string;
        types?: readonly string[];
        afterSeq?: number;
        limit?: number;
      }) {
        return events
          .filter(
            (event) =>
              event.seq > (options.afterSeq ?? 0) &&
              (options.runId === undefined || event.runId === options.runId) &&
              (options.types === undefined || options.types.includes(event.type)),
          )
          .slice(0, options.limit ?? 100);
      },
    },
  };
}

const project = store();
const knowledge = store();

vi.mock("../src/workspace-launch-service.js", () => ({
  locateWorkspaceSession: async () => ({
    previous: { provider: "claude", sessionId: SESSION_ID },
    repositoryRoot: "/nonexistent/turn-summary-entry",
  }),
}));
vi.mock("@lervo/project-storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openProjectStorage: async () => ({ events: project.reader, close: async () => {} }),
  openKnowledgeStoreStorage: async () => ({ events: knowledge.reader, close: async () => {} }),
}));
vi.mock("@lervo/repository-knowledge-runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  knowledgeStoreWritable: () => true,
}));

const { summarizeWorkspaceTurns } = await import("../src/turn-summary-service.js");
const { terminalProviderSessionDigest } = await import("../src/terminal-event-coordinates.js");
const { hostedSessionRunId } = await import("../src/hosted-session-events.js");

const MINUTE = 60_000;
const T0 = Date.parse("2026-12-15T00:00:00.000Z");
const digest = terminalProviderSessionDigest("claude", SESSION_ID);
const runId = `run_unmanaged_${digest.slice(7, 31)}`;
const knowledgeDigest = `sha256:${createHash("sha256").update(SESSION_ID).digest("hex")}`;
const RULE = `rule_${"a".repeat(24)}`;

// The session starts 10 minutes before its first prompt (T0) with a session_start delivery, then
// has five turns 10 minutes apart, each with one usage record and its observation.
knowledge.append("run_knowledge", "knowledge.delivery.recorded", T0 - 10 * MINUTE, {
  sessionDigest: knowledgeDigest,
  turnDigest: "turn_session_start",
  trigger: "session_start",
  adapter: "claude",
  loadedRuleIds: [RULE],
  omittedRules: [],
});
for (let index = 0; index < 5; index += 1) {
  const at = T0 + index * 10 * MINUTE;
  const context = project.append(runId, "terminal.context.prepared", at, {
    providerSessionDigest: digest,
  });
  project.append(hostedSessionRunId(WORKSPACE), "resource.usage.recorded", at + 30_000, {
    hostedSession: { provider: "claude", providerSessionDigest: digest },
    usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10 },
    costUsd: 0.01,
  });
  project.append(runId, "terminal.turn.observed", at + MINUTE, {
    contextEventId: context.eventId,
    referenceCount: 0,
  });
}

const window = (index: number, withEnd = true) => ({
  startedAtMs: T0 + index * 10 * MINUTE - 1_000,
  ...(withEnd ? { endedAtMs: T0 + index * 10 * MINUTE + 2 * MINUTE } : {}),
});

describe("turn.summary entrypoint", () => {
  it("counts the session start's delivery in the session's first turn", async () => {
    const result = await summarizeWorkspaceTurns({ workspaceId: WORKSPACE, turns: [window(0)] });
    expect(result.turns[0]?.given.ownerRules).toEqual({ prepared: 1, omitted: 0, reached: 0 });
  });

  it("does not reach back to the session start for a later page", async () => {
    const result = await summarizeWorkspaceTurns({ workspaceId: WORKSPACE, turns: [window(2)] });
    expect(result.turns[0]?.usage?.inputTokens).toBe(100);
    expect(result.turns[0]?.given.ownerRules).toBeUndefined();
  });

  it("reads up to the last asked turn's end, not the first one's", async () => {
    const result = await summarizeWorkspaceTurns({
      workspaceId: WORKSPACE,
      turns: [window(1), window(2), window(3)],
    });
    expect(result.turns.map((turn) => turn?.usage?.inputTokens ?? null)).toEqual([100, 100, 100]);
  });

  it("reads to the newest record for a latest turn with no end yet", async () => {
    const result = await summarizeWorkspaceTurns({
      workspaceId: WORKSPACE,
      turns: [window(3), window(4, false)],
    });
    expect(result.turns.map((turn) => turn?.usage?.inputTokens ?? null)).toEqual([100, 100]);
  });
});
