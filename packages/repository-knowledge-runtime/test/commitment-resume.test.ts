import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  agentMemoryItemId,
  anchorKey,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type Anchor,
  type AnchorState,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { recordAgentMemory, type AgentMemoryEvidenceCheck } from "../src/agent-memory-store.js";
import {
  decideCommitmentResumes,
  forgeWaits,
  oldestReviewSince,
  pollableWaits,
  polledAnchors,
  settledCiWaits,
} from "../src/commitment-resume.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });
const since = "2026-12-01T11:00:00.000Z";
const now = new Date("2026-12-01T12:00:00.000Z");
const pr = (number: number): Anchor => ({ kind: "pull_request", repository: "o/r", number });

async function project(schema: 20 | 21 = 21): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-commitment-resume-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_commitment_resume" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: schema,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: schema,
    close: async () => {},
  };
}

const waitOn = (event: AgentMemoryWait["event"], anchor: Anchor | null): AgentMemoryWait =>
  event === "room_answered"
    ? { event, anchor: null, fromAgentId: orin, conversationId: null, since }
    : { event, anchor, fromAgentId: null, conversationId: null, since };

function commitment(subject: string, wait: AgentMemoryWait, owner = juno): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId: owner,
    workspaceId: `wsp_${"c".repeat(24)}`,
    subject,
    kind: "commitment",
    text: `Work on ${subject}.`,
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    waitsOn: wait,
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
  };
}

function prState(number: number, value: "open" | "merged"): [string, AnchorState] {
  return [
    anchorKey(pr(number)),
    {
      verdict: value === "open" ? "current" : "closed",
      anchor: pr(number),
      now: {
        kind: "pull_request",
        pullRequest: { state: value, head: "a".repeat(40), commitOnBranch: null },
      },
      checkedAtMs: now.getTime(),
    },
  ];
}

describe("event resume's decision (ADR-0696 part 2)", () => {
  it("finds every agent's forge waits, and nothing below schema 21", async () => {
    const storage = await project();
    for (const entry of [
      commitment("merge/9", waitOn("pr_merged", pr(9))),
      commitment("review/8", waitOn("review_commented", pr(8)), orin),
      commitment("answer", waitOn("room_answered", null)),
    ])
      await recordAgentMemory(storage, { entry, checkEvidence: verified });
    const waits = await forgeWaits(storage);
    if (waits.status !== "read") throw new Error(waits.status);
    // An answer in a room is resumed by the room router, not by a forge poll.
    expect(waits.waiting.map((commitment) => commitment.subject).sort()).toEqual([
      "merge/9",
      "review/8",
    ]);
    expect(polledAnchors(waits.waiting)).toEqual(
      expect.arrayContaining([
        { anchor: pr(9), comments: false },
        { anchor: pr(8), comments: true },
      ]),
    );
    expect(oldestReviewSince(waits.waiting)).toBe(since);
    expect(await forgeWaits(await project(20))).toEqual({ status: "off" });
  });

  it("resumes each ended wait once, and leaves waiting and unchecked ones", async () => {
    const storage = await project();
    for (const entry of [
      commitment("merge/9", waitOn("pr_merged", pr(9))),
      commitment("merge/7", waitOn("pr_merged", pr(7))),
      commitment("review/8", waitOn("review_commented", pr(8)), orin),
      commitment("review/6", waitOn("review_commented", pr(6))),
      commitment("merge/5", waitOn("pr_merged", pr(5))),
    ])
      await recordAgentMemory(storage, { entry, checkEvidence: verified });
    const waits = await forgeWaits(storage);
    if (waits.status !== "read") throw new Error(waits.status);
    const decision = await decideCommitmentResumes({
      storage,
      waits,
      anchorStates: new Map([prState(9, "merged"), prState(7, "open"), prState(5, "merged")]),
      // merge/5 was already resumed after its wait began.
      resumed: [
        {
          itemId: agentMemoryItemId(juno, "merge/5"),
          event: "pr_merged",
          fromAgentId: null,
          occurredAt: "2026-12-01T11:30:00.000Z",
        },
      ],
      comments: (wait) =>
        wait.anchor?.kind === "pull_request" && wait.anchor.number === 8
          ? [{ at: "2026-12-01T11:10:00.000Z", authorAgentId: juno }]
          : null,
      unrecordedAgents: new Set(),
      now,
    });
    // Juno's review ends Orin's wait; PR 9 merged ends Juno's.
    expect(decision.ended.map((commitment) => commitment.subject).sort()).toEqual([
      "merge/9",
      "review/8",
    ]);
    expect(
      decision.unchecked.map(({ commitment, reason }) => [commitment.subject, reason]),
    ).toEqual([["review/6", "observations_unreadable"]]);
  });

  it("stops polling a resumed wait and a CI wait on a pull request that ended", async () => {
    const storage = await project();
    for (const entry of [
      commitment("merge/9", waitOn("pr_merged", pr(9))),
      commitment("ci/4", waitOn("ci_completed", pr(4))),
    ])
      await recordAgentMemory(storage, { entry, checkEvidence: verified });
    const waits = await forgeWaits(storage);
    if (waits.status !== "read") throw new Error(waits.status);
    const resumed = [
      {
        itemId: agentMemoryItemId(juno, "merge/9"),
        event: "pr_merged" as const,
        fromAgentId: null,
        occurredAt: "2026-12-01T11:30:00.000Z",
      },
    ];
    const decision = await decideCommitmentResumes({
      storage,
      waits,
      anchorStates: new Map([prState(4, "merged")]),
      resumed,
      comments: () => [],
      unrecordedAgents: new Set(),
      now,
    });
    expect(decision.unchecked.map(({ reason }) => reason)).toEqual(["pull_request_ended"]);
    // Nothing is left to poll, so the poll stops.
    expect(pollableWaits(waits.waiting, resumed, settledCiWaits(decision))).toEqual([]);
    expect(
      pollableWaits(waits.waiting, [], new Set())
        .map((wait) => wait.subject)
        .sort(),
    ).toEqual(["ci/4", "merge/9"]);
  });

  it("keeps polling a CI wait whose checks a later read can change, and ends it then", async () => {
    const storage = await project();
    await recordAgentMemory(storage, {
      entry: commitment("ci/4", waitOn("ci_completed", pr(4))),
      checkEvidence: verified,
    });
    const waits = await forgeWaits(storage);
    if (waits.status !== "read") throw new Error(waits.status);
    const head = "a".repeat(40);
    const withChecks = (headSha: string): [string, AnchorState] => [
      anchorKey(pr(4)),
      {
        verdict: "current",
        anchor: pr(4),
        now: {
          kind: "pull_request",
          pullRequest: {
            state: "open",
            head,
            commitOnBranch: null,
            ci: { headSha, checkCount: 2, allCompleted: true, conclusion: "success" },
          },
        },
        checkedAtMs: now.getTime(),
      },
    ];
    const unreachable: [string, AnchorState] = [
      anchorKey(pr(4)),
      { verdict: "unverified", anchor: pr(4), reason: "forge_unreachable", checkedAtMs: 0 },
    ];
    const decide = (state: [string, AnchorState]) =>
      decideCommitmentResumes({
        storage,
        waits,
        anchorStates: new Map([state]),
        resumed: [],
        comments: () => [],
        unrecordedAgents: new Set(),
        now,
      });
    // Right after a push the summary can name the commit before; a later read names the head.
    for (const first of [withChecks("b".repeat(40)), unreachable]) {
      const round = await decide(first);
      expect(round.unchecked.map(({ reason }) => reason)).toHaveLength(1);
      const settled = settledCiWaits(round);
      expect(pollableWaits(waits.waiting, [], settled).map((wait) => wait.subject)).toEqual([
        "ci/4",
      ]);
      expect((await decide(withChecks(head))).ended.map((wait) => wait.subject)).toEqual(["ci/4"]);
    }
  });
});
