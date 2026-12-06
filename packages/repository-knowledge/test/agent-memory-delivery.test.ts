import { describe, expect, it } from "vitest";

import {
  anchorKey,
  selectAgentMemoryAtStart,
  selectAgentMemoryForAction,
  selectAgentMemoryHandoff,
  selectAgentMemoryRecall,
  type AgentMemoryAnchorView,
  type AgentMemoryEntry,
  type Anchor,
  type DeliverableAgentMemory,
} from "../src/index.js";

const agentId = `agt_${"a".repeat(24)}`;
const here = `wsp_${"b".repeat(24)}`;
const pr = (number: number): Anchor => ({ kind: "pull_request", repository: "o/r", number });

function stored(index: number, overrides: Partial<AgentMemoryEntry> = {}): DeliverableAgentMemory {
  return {
    itemId: `memory_${index.toString(16).padStart(24, "0")}`,
    contentHash: `sha256:${index.toString(16).padStart(64, "0")}`,
    version: index,
    entry: {
      schemaVersion: 1,
      agentId,
      workspaceId: null,
      subject: `area/topic-${index}`,
      kind: "decision",
      text: `Decision ${index} for later work.`,
      scope: { paths: [], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      level: "agent",
      recordedAt: "2026-12-01T10:00:00.000Z",
      ...overrides,
    },
  };
}

const none = new Map<string, AgentMemoryAnchorView>();

describe("agent memory delivery (ADR-0693)", () => {
  it("starts with subject lines only: commitments, this conversation, then the newest", () => {
    const entries = [
      stored(1),
      stored(2, { workspaceId: here }),
      stored(3),
      stored(4, { kind: "commitment", closesOn: [pr(9)] }),
    ];
    const selection = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: here,
      characterLimit: 2000,
    });
    expect(selection.text.split("\n").slice(1)).toEqual([
      "- commitment area/topic-4",
      "- decision area/topic-2",
      "- decision area/topic-3",
      "- decision area/topic-1",
    ]);
    expect(selection.text).not.toContain("Decision");
    expect(selection.loadedMemory.every((load) => load.form === "subject")).toBe(true);
  });

  it("names an entry no check against canon settled, at start and with its text", () => {
    const unsettled = {
      ...stored(5, { scope: { paths: [], actions: ["merge"] } }),
      canonUnchecked: "check_failed",
    };
    expect(
      selectAgentMemoryAtStart({
        entries: [unsettled],
        states: none,
        conversationId: null,
        characterLimit: 2000,
      }).text,
    ).toContain("- decision area/topic-5 (unchecked against owner rules: check_failed)");
    expect(
      selectAgentMemoryForAction({
        entries: [unsettled],
        states: none,
        trigger: { kind: "action", action: "merge" },
        delivered: {},
        characterLimit: 1500,
      }).text,
    ).toContain("(unchecked against owner rules: check_failed): Decision 5 for later work.");
  });

  it("fills only its share of the start budget and names what it left out", () => {
    const entries = Array.from({ length: 30 }, (_, index) => stored(index + 1));
    const selection = selectAgentMemoryAtStart({
      entries,
      states: none,
      conversationId: null,
      characterLimit: 2000,
    });
    expect(selection.text.length).toBeLessThanOrEqual(500);
    expect(selection.loadedMemory.length + selection.omittedMemory.length).toBe(30);
    expect(selection.omittedMemory[0]).toMatchObject({ reason: "character_limit" });
    expect(
      selectAgentMemoryAtStart({ entries, states: none, conversationId: null, characterLimit: 0 })
        .text,
    ).toBe("");
  });

  it("marks an entry whose anchor moved as stale, with the current state beside it", () => {
    const entry = stored(1, { anchors: [pr(888)] });
    const states = new Map([[anchorKey(pr(888)), { state: "stale" as const, note: "merged" }]]);
    const selection = selectAgentMemoryAtStart({
      entries: [entry],
      states,
      conversationId: null,
      characterLimit: 2000,
    });
    expect(selection.text).toContain("- decision area/topic-1 (stale: PR #888 merged)");
    expect(selection.loadedMemory).toEqual([
      { itemId: entry.itemId, form: "subject", anchors: "stale" },
    ]);
  });

  it("gives an entry's text before the read or action its scope matches, once", () => {
    const entry = stored(1, { scope: { paths: ["packages/schemas/src/"], actions: ["merge"] } });
    const read = selectAgentMemoryForAction({
      entries: [entry],
      states: none,
      trigger: { kind: "read", paths: ["packages/schemas/src/event.ts"] },
      delivered: {},
      characterLimit: 1500,
    });
    expect(read.text).toContain("Decision 1 for later work.");
    expect(read.deliveredText).toEqual({ [entry.itemId]: entry.contentHash });
    expect(
      selectAgentMemoryForAction({
        entries: [entry],
        states: none,
        trigger: { kind: "action", action: "merge" },
        delivered: read.deliveredText,
        characterLimit: 1500,
      }).text,
    ).toBe("");
    expect(
      selectAgentMemoryForAction({
        entries: [entry],
        states: none,
        trigger: { kind: "read", paths: ["apps/cli/src/main.ts"] },
        delivered: {},
        characterLimit: 1500,
      }).selectedMemoryIds,
    ).toEqual([]);
  });

  it("gives every text of an unmerged entry, and asks its agent to write them as one (ADR-0726)", () => {
    const entry = stored(1, {
      scope: { paths: ["packages/schemas/src/"], actions: [] },
      unmerged: [
        {
          text: "Another session's text on the subject.",
          kind: "result",
          sessionDigest: null,
          recordedAt: "2026-12-01T09:00:00.000Z",
        },
      ],
    });
    const text = selectAgentMemoryForAction({
      entries: [entry],
      states: none,
      trigger: { kind: "read", paths: ["packages/schemas/src/event.ts"] },
      delivered: {},
      characterLimit: 1500,
    }).text;
    expect(text).toContain("Decision 1 for later work.");
    expect(text).toContain(
      "  - also written 2026-12-01T09:00:00.000Z (result): Another session's text on the subject.",
    );
    expect(text).toContain(
      "write them as one with `lervo agent memory record --subject area/topic-1`",
    );
  });

  it("recalls on a named anchor, commit, path, or subject, and never on a matching word", () => {
    const entries = [
      stored(1, { anchors: [pr(888)] }),
      stored(2, { anchors: [{ kind: "plan_item", itemId: `pli_${"c".repeat(24)}` }] }),
      stored(3, {
        source: {
          origin: "agent_record",
          sessionDigest: null,
          workDigest: null,
          evidence: [{ kind: "commit", sha: "e30ca70551234567890abcdef1234567890abcd" }],
        },
      }),
      stored(4, { subject: "knowledge-store/schema-21" }),
      stored(5, { text: "The parser decision." }),
    ];
    const recall = (prompt: string, anchors: Anchor[] = []) =>
      selectAgentMemoryRecall({
        entries,
        states: none,
        prompt,
        promptAnchors: anchors,
        delivered: {},
        characterLimit: 1500,
      }).selectedMemoryIds;
    expect(recall("Where is PR #888?", [pr(888)])).toEqual([entries[0]!.itemId]);
    expect(recall("Close pli_cccccccc", [{ kind: "plan_item", itemId: "pli_cccccccc" }])).toEqual([
      entries[1]!.itemId,
    ]);
    expect(recall("Revert e30ca7055.")).toEqual([entries[2]!.itemId]);
    expect(recall("What about knowledge-store/schema-21?")).toEqual([entries[3]!.itemId]);
    expect(recall("Which parser decision did we make?")).toEqual([]);
    expect(
      selectAgentMemoryRecall({
        entries: Array.from({ length: 5 }, (_, index) =>
          stored(index + 10, { anchors: [pr(888)] }),
        ),
        states: none,
        prompt: "PR #888",
        promptAnchors: [pr(888)],
        delivered: {},
        characterLimit: 1500,
      }).selectedMemoryIds,
    ).toHaveLength(3);
  });

  it("hands over another agent's subject lines on what the prompt names, never their text", () => {
    const theirs = stored(7, { agentId: `agt_${"f".repeat(24)}`, anchors: [pr(888)] });
    const handoff = selectAgentMemoryHandoff({
      entries: [theirs, stored(8, { agentId: `agt_${"f".repeat(24)}` })],
      prompt: "Take over PR #888",
      promptAnchors: [pr(888)],
      delivered: {},
      characterLimit: 1500,
    });
    expect(handoff.text).toContain(
      `- decision area/topic-7 (agent agt_${"f".repeat(24)}, agent_record in no conversation)`,
    );
    expect(handoff.text).not.toContain("Decision 7");
    expect(handoff.selectedMemoryIds).toEqual([theirs.itemId]);
    expect(
      selectAgentMemoryHandoff({
        entries: [theirs],
        prompt: "Take over PR #888",
        promptAnchors: [pr(888)],
        delivered: handoff.deliveredText,
        characterLimit: 1500,
      }).selectedMemoryIds,
    ).toEqual([]);
    // From then on its text arrives as for the agent's own, saying whose it is.
    const recalled = selectAgentMemoryRecall({
      entries: [theirs],
      states: none,
      prompt: "Merge PR #888 now",
      promptAnchors: [pr(888)],
      delivered: handoff.deliveredText,
      characterLimit: 1500,
    });
    expect(recalled.text).toContain(
      `- decision area/topic-7 (handed over: agt_${"f".repeat(24)}'s): Decision 7 for later work.`,
    );
    expect(recalled.deliveredText).toEqual({ [theirs.itemId]: theirs.contentHash });
  });
});
