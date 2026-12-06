import type { WorkstreamSnapshot } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import type { SessionCheckpoint } from "../src/session-checkpoint.js";
import {
  checkpointToResume,
  HANDOVER_CHARACTERS,
  HANDOVER_CLOSING,
  handoverBlock,
} from "../src/session-handover.js";

const checkpoint = (over: Partial<SessionCheckpoint>): SessionCheckpoint => ({
  schemaVersion: 1,
  provider: "claude",
  sessionId: "s-old",
  agentId: "agt_juno",
  worktree: "/work/juno",
  at: "2026-12-06T01:00:00.000Z",
  trigger: "stop",
  lastMessage: "CI를 지켜보는 중입니다. 통과하면 #1230을 머지합니다.",
  commands: [{ text: "gh pr checks 1230 --watch", status: "succeeded" }],
  background: ["gh pr checks 1230 --watch"],
  records: ["pli_0123456789abcdef01234567"],
  ...over,
});

const snapshot = {
  workstreamId: "wks_1",
  revision: 7,
  status: "active",
  title: "Juno: memory handover",
  objective: "Ship ADR-0726 decision 0.",
  nextActions: ["Merge #1230 once CI is green", "Run the compaction probes"],
  blockers: [],
  notes: [],
  references: [],
  updatedAt: "2026-12-06T00:30:00.000Z",
} as unknown as WorkstreamSnapshot;

describe("the handover block (ADR-0726 decision 0)", () => {
  it("resumes this session's own checkpoint, else the agent's newest in the same checkout", () => {
    const own = checkpoint({ sessionId: "s-now" });
    const other = checkpoint({ sessionId: "s-old" });
    const elsewhere = checkpoint({ sessionId: "s-far", worktree: "/work/other" });
    const input = { sessionId: "s-now", agentId: "agt_juno", worktree: "/work/juno" };
    expect(checkpointToResume([other, own], input)).toBe(own);
    expect(checkpointToResume([elsewhere, other], { ...input, sessionId: "s-new" })).toBe(other);
    // A session with no agent resumes only its own.
    expect(checkpointToResume([other], { ...input, sessionId: "s-new", agentId: null })).toBeNull();
  });

  it("opens with where the agent left off, its whole workstream, and its work, and closes with the instruction", () => {
    const text = handoverBlock({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [checkpoint({})],
      workstream: { snapshot, freshness: { head: "b", commitsSince: 0, workChangedSince: 0 } },
      work: ["Lervo work: 1 is yours (`lervo work list`).", '- pli_1 "Merge #1230": yours to do'],
      now: Date.parse("2026-12-06T01:05:00.000Z"),
    })!;
    expect(text.startsWith("Lervo handover:")).toBe(true);
    expect(text).toContain("Where you left off (your session s-old, at the end of a turn");
    expect(text).toContain("CI를 지켜보는 중입니다");
    expect(text).toContain("`gh pr checks 1230 --watch` (succeeded)");
    expect(text).toContain("Started in the background (check whether each still runs)");
    expect(text).toContain("Your workstream (revision 7, current)");
    expect(text).toContain("- Next 1: Merge #1230 once CI is green");
    expect(text).toContain("- Next 2: Run the compaction probes");
    expect(text).toContain('- pli_1 "Merge #1230": yours to do');
    expect(text.endsWith(HANDOVER_CLOSING)).toBe(true);
    expect([...text].length).toBeLessThanOrEqual(HANDOVER_CHARACTERS);
  });

  it("marks a moved workstream stale with what changed, instead of withholding it", () => {
    const text = handoverBlock({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [],
      workstream: { snapshot, freshness: { head: "c", commitsSince: 3, workChangedSince: 2 } },
      work: [],
    })!;
    expect(text).toContain(
      "Your workstream (revision 7, stale: 3 commits since it was written; 2 of your work records changed since)",
    );
    expect(text).toContain("- Next 1: Merge #1230 once CI is green");
  });

  it("names the agent's other live sessions, and nothing when there is nothing to hand over", () => {
    const now = Date.parse("2026-12-06T01:05:00.000Z");
    const text = handoverBlock({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [
        checkpoint({ sessionId: "s-own", worktree: "/work/juno" }),
        checkpoint({
          sessionId: "s-live",
          worktree: "/work/side",
          lastMessage: "Reviewing #1231.",
        }),
        checkpoint({
          sessionId: "s-stale",
          worktree: "/work/side",
          at: "2026-12-05T01:00:00.000Z",
        }),
      ],
      workstream: null,
      work: [],
      now,
    })!;
    expect(text).toContain("Your other live sessions (do not repeat their steps):");
    expect(text).toContain("s-live");
    expect(text).not.toContain("s-stale");
    expect(
      handoverBlock({
        sessionId: "s",
        agentId: null,
        worktree: "/w",
        checkpoints: [],
        workstream: null,
        work: [],
      }),
    ).toBeNull();
  });

  it("stays within its share however long the workstream", () => {
    const long = {
      ...snapshot,
      nextActions: Array.from({ length: 32 }, (_, i) => `step ${i} ${"y".repeat(900)}`),
    };
    const text = handoverBlock({
      sessionId: "s",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [checkpoint({ lastMessage: "z".repeat(600) })],
      workstream: {
        snapshot: long as WorkstreamSnapshot,
        freshness: { head: "b", commitsSince: 0, workChangedSince: 0 },
      },
      work: [],
    })!;
    expect([...text].length).toBeLessThanOrEqual(HANDOVER_CHARACTERS);
    expect(text).toMatch(/\(\d+ more not shown\)/u);
    expect(text.endsWith(HANDOVER_CLOSING)).toBe(true);
  });
});
