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
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type Anchor,
  type AnchorState,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  checkCommitmentGate,
  commitmentWaitOutcome,
  type CommitmentGateInput,
} from "../src/agent-commitment-gate.js";
import {
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "../src/agent-memory-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const otherId = `agt_${"b".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });
const now = new Date("2026-12-01T12:00:00.000Z");
const since = "2026-12-01T11:00:00.000Z";
const pr = (number: number): Anchor => ({ kind: "pull_request", repository: "o/r", number });

async function project(schema: 20 | 21 = 21): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-commitment-gate-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_commitment_gate1" }));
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

function commitment(
  subject: string,
  closesOn: Anchor[],
  waitsOn: AgentMemoryWait | null = null,
  owner = agentId,
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId: owner,
    workspaceId: null,
    subject,
    kind: "commitment",
    text: `Work on ${subject}.`,
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: closesOn,
    closesOn,
    waitsOn,
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
  };
}

const wait = (event: AgentMemoryWait["event"], anchor: Anchor | null): AgentMemoryWait =>
  event === "room_answered"
    ? { event, anchor: null, fromAgentId: otherId, conversationId: null, since }
    : { event, anchor, fromAgentId: null, conversationId: null, since };

function prState(number: number, value: "open" | "merged" | "closed"): AnchorState {
  return {
    verdict: value === "open" ? "current" : "closed",
    anchor: pr(number),
    now: {
      kind: "pull_request",
      pullRequest: { state: value, head: "a".repeat(40), commitOnBranch: null },
    },
    checkedAtMs: now.getTime(),
  };
}

function gate(
  storage: ProjectStorage,
  states: AnchorState[],
  overrides: Partial<CommitmentGateInput> = {},
) {
  const asked: Anchor[][] = [];
  const result = checkCommitmentGate({
    storage,
    agentId,
    checkAnchors: async (anchors) => {
      asked.push([...anchors]);
      return states;
    },
    checkEvidence: verified,
    resumed: [],
    now,
    ...overrides,
  });
  return { result, asked };
}

async function record(storage: ProjectStorage, ...entries: AgentMemoryEntry[]) {
  for (const entry of entries) await recordAgentMemory(storage, { entry, checkEvidence: verified });
}

const id = (subject: string, owner = agentId) => agentMemoryItemId(owner, subject);

describe("the Stop gate's commitment check (ADR-0695 part 1)", () => {
  it("is off where the store writes below schema 21, distinct from a store it cannot read", async () => {
    const below = await project(20);
    expect(await gate(below, []).result).toEqual({ status: "off" });
    const storage = await project();
    const unreadable = {
      ...storage,
      events: new Proxy(storage.events, {
        get() {
          throw new Error("disk I/O error");
        },
      }),
    };
    expect(await gate(unreadable, []).result).toEqual({ status: "unreadable" });
  });

  it("names a commitment that waits on nothing, and one whose awaited merge happened", async () => {
    const storage = await project();
    await record(
      storage,
      commitment("work/now", [pr(1)]),
      commitment("work/merged", [pr(9)], wait("pr_merged", pr(2))),
      commitment("work/open", [pr(9)], wait("pr_merged", pr(3))),
      commitment("work/closed", [pr(9)], wait("pr_closed", pr(4))),
      commitment("work/other", [pr(1)], null, otherId),
    );
    const { result, asked } = gate(storage, [
      prState(1, "open"),
      prState(2, "merged"),
      prState(3, "open"),
      prState(4, "merged"),
      prState(9, "open"),
    ]);
    const checked = await result;
    expect(checked.status).toBe("checked");
    if (checked.status !== "checked") return;
    expect(checked.actionable.map((commitment) => commitment.subject).sort()).toEqual([
      "work/merged",
      "work/now",
    ]);
    expect(checked.unchecked).toEqual([]);
    // One check covers what closes each commitment and what each waits on, never another agent's.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.map((anchor) => (anchor as { number: number }).number).sort()).toEqual([
      1, 2, 3, 4, 9,
    ]);
  });

  it("closes a commitment whose merge already landed as a result instead of naming it", async () => {
    const storage = await project();
    await record(storage, commitment("work/landed", [pr(5)]), commitment("work/now", [pr(6)]));
    const checked = await gate(storage, [prState(5, "merged"), prState(6, "open")]).result;
    expect(checked).toMatchObject({
      status: "checked",
      closed: [id("work/landed")],
      actionable: [{ itemId: id("work/now"), subject: "work/now" }],
    });
    const kinds = (await readAgentMemory(storage, agentId)).entries.map((stored) => [
      stored.entry.subject,
      stored.entry.kind,
    ]);
    expect(Object.fromEntries(kinds)).toEqual({
      "work/landed": "result",
      "work/now": "commitment",
    });
  });

  it("keeps a wait it could not check waiting, and names it with its reason", async () => {
    const storage = await project();
    await record(storage, commitment("work/merge", [pr(9)], wait("pr_merged", pr(7))));
    const checked = await gate(storage, [
      prState(9, "open"),
      { verdict: "unverified", anchor: pr(7), reason: "forge_unreachable", checkedAtMs: 0 },
    ]).result;
    expect(checked).toMatchObject({
      status: "checked",
      actionable: [],
      unchecked: [{ itemId: id("work/merge"), reason: "forge_unreachable" }],
    });
  });

  it("ends an event wait only once event resume recorded it after the wait began", async () => {
    const storage = await project();
    await record(
      storage,
      commitment("work/review", [pr(9)], wait("review_commented", pr(8))),
      commitment("work/answer", [pr(9)], wait("room_answered", null)),
      commitment("work/ci", [pr(9)], wait("ci_completed", pr(8))),
    );
    const resumed = [
      {
        itemId: id("work/review"),
        event: "review_commented",
        fromAgentId: null,
        occurredAt: now.toISOString(),
      },
      // A record of another event, or from before the wait began, ends nothing.
      {
        itemId: id("work/ci"),
        event: "review_commented",
        fromAgentId: null,
        occurredAt: now.toISOString(),
      },
      {
        itemId: id("work/answer"),
        event: "room_answered",
        fromAgentId: otherId,
        occurredAt: "2026-12-01T10:30:00.000Z",
      },
    ] as const;
    const checked = await gate(storage, [prState(9, "open"), prState(8, "open")], { resumed })
      .result;
    expect(checked).toMatchObject({
      status: "checked",
      actionable: [{ subject: "work/review" }],
      unchecked: [],
    });
  });

  it("calls a hand-off whose giver's decision was not written unchecked, handoff_incomplete", async () => {
    const storage = await project();
    const shared = wait("pr_merged", pr(3));
    await record(
      storage,
      commitment("work/handed", [pr(9)], shared),
      commitment("work/handed", [pr(9)], shared, otherId),
    );
    const checked = await gate(storage, [prState(9, "open"), prState(3, "merged")]).result;
    expect(checked).toMatchObject({
      status: "checked",
      actionable: [],
      unchecked: [{ itemId: id("work/handed"), reason: "handoff_incomplete" }],
    });
  });

  it("ends an answer's wait only on a resumed record from the awaited agent", () => {
    const answer = wait("room_answered", null);
    const record = (fromAgentId: string) => ({
      itemId: id("work/answer"),
      event: "room_answered" as const,
      fromAgentId,
      occurredAt: now.toISOString(),
    });
    const outcome = (resumed: ReturnType<typeof record>[]) =>
      commitmentWaitOutcome({
        itemId: id("work/answer"),
        wait: answer,
        anchorStates: new Map(),
        resumed,
        history: [],
        now,
      });
    expect(outcome([record(otherId)])).toEqual({ outcome: "ended" });
    expect(outcome([record(`agt_${"c".repeat(24)}`)])).toEqual({ outcome: "waiting" });
    expect(outcome([])).toEqual({ outcome: "waiting" });
  });
});
