import type { WorkstreamSnapshot } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import type { SessionCheckpoint } from "../src/session-checkpoint.js";
import {
  checkpointToResume,
  RESUME_CHARACTERS,
  RESUME_CLOSING,
  RESUME_HEADINGS,
  resumeBlock,
} from "../src/session-resume.js";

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

describe("the agent's restored working state (ADR-0726 decision 0)", () => {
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

  it("reads as the agent's own state and plan, and closes by telling it to continue", () => {
    const text = resumeBlock({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [checkpoint({})],
      workstream: { snapshot, freshness: { head: "b", commitsSince: 0, workChangedSince: 0 } },
      work: ["Lervo work: 1 is yours (`lervo work list`).", '- pli_1 "Merge #1230": yours to do'],
      now: Date.parse("2026-12-06T01:05:00.000Z"),
    })!;
    expect(text.startsWith(RESUME_HEADINGS.startup)).toBe(true);
    expect(text).toContain("What you were doing (in your previous session s-old");
    expect(text).toContain("CI를 지켜보는 중입니다");
    expect(text).toContain("- You last ran: `gh pr checks 1230 --watch` (succeeded)");
    expect(text).toContain(
      "You started in the background, and may still be waiting on: `gh pr checks 1230 --watch`. Check whether each still runs.",
    );
    expect(text).toContain("Your plan (workstream revision 7, current)");
    expect(text).toContain("- Your next step 1: Merge #1230 once CI is green");
    expect(text).toContain("- Your next step 2: Run the compaction probes");
    expect(text).toContain('- pli_1 "Merge #1230": yours to do');
    expect(text.endsWith(RESUME_CLOSING)).toBe(true);
    expect([...text].length).toBeLessThanOrEqual(RESUME_CHARACTERS);
  });

  it("marks a moved workstream stale with what changed, instead of withholding it", () => {
    const text = resumeBlock({
      sessionId: "s-new",
      agentId: "agt_juno",
      worktree: "/work/juno",
      checkpoints: [],
      workstream: { snapshot, freshness: { head: "c", commitsSince: 3, workChangedSince: 2 } },
      work: [],
    })!;
    expect(text).toContain(
      "Your plan (workstream revision 7, stale: 3 commits since it was written; 2 of your work records changed since)",
    );
    expect(text).toContain("- Your next step 1: Merge #1230 once CI is green");
  });

  it("names the agent's other live sessions, and nothing when there is nothing to hand over", () => {
    const now = Date.parse("2026-12-06T01:05:00.000Z");
    const text = resumeBlock({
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
    expect(text).toContain(
      "You are also working in other sessions right now; do not repeat their steps:",
    );
    expect(text).toContain("s-live");
    expect(text).not.toContain("s-stale");
    expect(
      resumeBlock({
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
    const text = resumeBlock({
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
    expect([...text].length).toBeLessThanOrEqual(RESUME_CHARACTERS);
    expect(text).toMatch(/\(\d+ more not shown\)/u);
    expect(text.endsWith(RESUME_CLOSING)).toBe(true);
  });
});
