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
  assignWork,
  finishWork,
  ownerWrote,
  returnWork,
  type AgentMemoryEntry,
  type WorkAgent,
  type WorkVerdict,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { reportAgentMemory } from "../src/agent-memory-report.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import { recordKnowledgeDelivery } from "../src/knowledge-store-delivery.js";
import { moveWork } from "../src/work-record-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-report-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_report1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 22,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 22,
    close: async () => {},
  };
}

const agent = (hex: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${hex.repeat(24)}`,
  workspaceId: "wsp_room",
});
const [yuna, juno, orin, noel] = [agent("1"), agent("2"), agent("3"), agent("4")];
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const result = (commit: string, verdict: WorkVerdict | null = null) => ({
  commit,
  branch: null,
  verdict,
  messageDigest: null,
});

/** Work `itemId` given to `to` at `given`, with its result `commit` at `done`. */
function committed(
  storage: ProjectStorage,
  work: { itemId: string; to: WorkAgent; commit: string; given: string; done: string },
  reviews: string | null = null,
) {
  const { itemId, to, given, done } = work;
  for (const [decide, now] of [
    [
      (ledger: Parameters<typeof assignWork>[0]) =>
        assignWork(ledger, {
          itemId,
          by: yuna,
          to,
          parentId: id(1),
          title: `work ${itemId}`,
          doneWhen: "it is done",
          after: [],
          reviews,
          now: given,
        }),
      given,
    ],
    [
      (ledger: Parameters<typeof finishWork>[0]) =>
        finishWork(ledger, {
          itemId,
          by: to,
          turnItemId: itemId,
          result: result(work.commit, reviews === null ? null : "approve"),
          now: done,
        }),
      done,
    ],
  ] as const)
    expect(moveWork(storage, decide, { now })).toMatchObject({ ok: true });
}

function ownerMessage(storage: ProjectStorage, now: string) {
  expect(
    moveWork(
      storage,
      (ledger) =>
        ownerWrote(ledger, {
          agent: yuna,
          itemId: id(1),
          title: "The owner's message",
          startsTurn: true,
          now,
        }),
      { now },
    ),
  ).toMatchObject({ ok: true });
}

/** Juno's lesson on apps/, recorded at `recordedAt`. */
async function lesson(storage: ProjectStorage, recordedAt: string): Promise<string> {
  const entry: AgentMemoryEntry = {
    schemaVersion: 1,
    agentId: juno.agentId,
    workspaceId: null,
    subject: "apps/layout",
    kind: "decision",
    text: "Keep one command per module.",
    scope: { paths: ["apps/**"], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt,
  };
  return (
    await recordAgentMemory(storage, {
      entry,
      checkEvidence: async () => ({ verdict: "verified" }),
    })
  ).itemId;
}

/** The text of `memoryId` reaching a session of `to` now (a delivery's time is the clock's). */
function deliver(storage: ProjectStorage, to: WorkAgent, memoryId: string, session: string) {
  recordKnowledgeDelivery(storage, {
    sessionDigest: `sha256:${session.repeat(64)}`,
    agentId: to.agentId,
    adapter: "claude",
    turnDigest: `sha256:${"9".repeat(64)}`,
    version: 1,
    trigger: "tool_call",
    decision: "context",
    selectedRuleIds: [],
    loadedRuleIds: [],
    omittedRules: [],
    outputCharacters: 10,
    memory: {
      selectedMemoryIds: [memoryId],
      loadedMemory: [{ itemId: memoryId, form: "text", anchors: "none" }],
      omittedMemory: [],
    },
  });
}

const sha = (hex: string) => hex.repeat(40);
const [A1, A2, B1, R1, GONE] = [sha("a"), sha("e"), sha("b"), sha("c"), sha("d")];
const at = (base: number, minutes: number) => new Date(base + minutes * 60_000).toISOString();

describe("lervo agent memory report (ADR-0726)", () => {
  it("measures work with and without a lesson, and only the weeks it names", async () => {
    const storage = await project();
    const t0 = Date.now();
    expect(
      moveWork(
        storage,
        (ledger) =>
          ownerWrote(ledger, {
            agent: yuna,
            itemId: id(1),
            title: "The owner's message",
            startsTurn: true,
            now: at(t0, -180),
          }),
        { now: at(t0, -180) },
      ),
    ).toMatchObject({ ok: true });
    // Before the lesson: Juno's work on apps/ is sent back.
    committed(storage, {
      itemId: id(2),
      to: juno,
      commit: A1,
      given: at(t0, -120),
      done: at(t0, -60),
    });
    expect(
      moveWork(storage, (ledger) => returnWork(ledger, { itemId: id(2), by: yuna }), {
        now: at(t0, -50),
      }),
    ).toMatchObject({ ok: true });
    // Juno gives it again; weeks that end before this see only the first commit.
    expect(
      moveWork(
        storage,
        (ledger) =>
          finishWork(ledger, {
            itemId: id(2),
            by: juno,
            turnItemId: id(2),
            result: result(A2),
            now: at(t0, -20),
          }),
        { now: at(t0, -20) },
      ),
    ).toMatchObject({ ok: true });
    // The lesson is said and its text reaches Juno now (a delivery's time is the clock's).
    const entry: AgentMemoryEntry = {
      schemaVersion: 1,
      agentId: juno.agentId,
      workspaceId: null,
      subject: "apps/layout",
      kind: "decision",
      text: "Keep one command per module.",
      scope: { paths: ["apps/**"], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      level: "agent",
      recordedAt: at(t0, -10),
    };
    const { itemId: memoryId } = await recordAgentMemory(storage, {
      entry,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    recordKnowledgeDelivery(storage, {
      sessionDigest: `sha256:${"1".repeat(64)}`,
      agentId: juno.agentId,
      adapter: "claude",
      turnDigest: `sha256:${"9".repeat(64)}`,
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [],
      loadedRuleIds: [],
      omittedRules: [],
      outputCharacters: 10,
      memory: {
        selectedMemoryIds: [memoryId],
        loadedMemory: [{ itemId: memoryId, form: "text", anchors: "none" }],
        omittedMemory: [],
      },
    });
    const delivered = Date.now();
    // After it: Juno's next work on apps/ passes, and Orin's review of it counts as no work.
    committed(storage, {
      itemId: id(3),
      to: juno,
      commit: B1,
      given: at(delivered, 1),
      done: at(delivered, 2),
    });
    committed(
      storage,
      { itemId: id(4), to: orin, commit: R1, given: at(delivered, 3), done: at(delivered, 4) },
      id(3),
    );
    const asked: string[][] = [];
    const changedPaths = async (commits: readonly string[]) => {
      asked.push([...commits]);
      return new Map(commits.map((commit) => [commit, ["apps/cli/src/main.ts"]]));
    };
    const report = (since: string, until: string) =>
      reportAgentMemory({
        project: storage,
        knowledge: storage,
        root: storage.paths.repositoryRoot,
        changedPaths,
        since,
        until,
      });

    const all = await report(at(t0, -180), at(delivered, 60));
    expect(asked.at(-1)!.sort()).toEqual([A1, A2, B1].sort());
    expect(all.corrections).toEqual({
      all: { works: 2, corrected: 1, share: 0.5 },
      pathsUnread: 0,
      withLesson: { works: 1, corrected: 0, share: 0 },
      beforeLesson: { works: 1, corrected: 1, share: 1 },
      withoutLesson: { works: 1, corrected: 1, share: 1 },
      repeated: { corrected: 1, repeated: 0, fileShare: 0 },
    });
    expect(all.use.byAgent[juno.agentId]).toMatchObject({ loaded: 0, loadedUnacknowledged: 1 });

    // Weeks that end before the lesson reached Juno see neither its text nor the work after it.
    const before = await report(at(t0, -180), at(t0, -30));
    expect(asked.at(-1)).toEqual([A1]);
    expect(before.corrections.all).toEqual({ works: 1, corrected: 1, share: 1 });
    expect(before.corrections.withLesson.works).toBe(0);
    expect(before.use.byAgent).toEqual({});
    // Weeks that start after the delivery count the work after it, but not the delivery.
    const after = await report(at(delivered, 1), at(delivered, 60));
    expect(after.corrections.all).toEqual({ works: 1, corrected: 0, share: 0 });
    expect(after.use.byAgent).toEqual({});
  });

  it("counts a work whose commit Git cannot read as neither with nor without a lesson", async () => {
    const storage = await project();
    const t0 = Date.now();
    moveWork(
      storage,
      (ledger) =>
        ownerWrote(ledger, {
          agent: yuna,
          itemId: id(1),
          title: "The owner's message",
          startsTurn: true,
          now: at(t0, -10),
        }),
      { now: at(t0, -10) },
    );
    committed(storage, {
      itemId: id(2),
      to: juno,
      commit: GONE,
      given: at(t0, -5),
      done: at(t0, -4),
    });
    const report = await reportAgentMemory({
      project: storage,
      knowledge: storage,
      root: storage.paths.repositoryRoot,
      changedPaths: async () => new Map(),
      since: at(t0, -60),
      until: at(t0, 60),
    });
    expect(report.corrections.all.works).toBe(1);
    expect(report.corrections.pathsUnread).toBe(1);
    expect(report.corrections.withLesson.works + report.corrections.withoutLesson.works).toBe(0);
  });

  it("counts a work with one commit Git cannot read as unread, though its other commit is read", async () => {
    const storage = await project();
    const t0 = Date.now();
    ownerMessage(storage, at(t0, -60));
    committed(storage, {
      itemId: id(2),
      to: juno,
      commit: A1,
      given: at(t0, -50),
      done: at(t0, -40),
    });
    for (const [move, now] of [
      [
        (ledger: Parameters<typeof returnWork>[0]) =>
          returnWork(ledger, { itemId: id(2), by: yuna }),
        at(t0, -30),
      ],
      [
        (ledger: Parameters<typeof finishWork>[0]) =>
          finishWork(ledger, {
            itemId: id(2),
            by: juno,
            turnItemId: id(2),
            result: result(GONE),
            now: at(t0, -20),
          }),
        at(t0, -20),
      ],
    ] as const)
      expect(moveWork(storage, move, { now })).toMatchObject({ ok: true });
    const report = await reportAgentMemory({
      project: storage,
      knowledge: storage,
      root: storage.paths.repositoryRoot,
      changedPaths: async (commits) =>
        new Map(commits.filter((commit) => commit === A1).map((commit) => [commit, ["apps/a.ts"]])),
      since: at(t0, -60),
      until: at(t0, 60),
    });
    expect(report.corrections.all.works).toBe(1);
    expect(report.corrections.pathsUnread).toBe(1);
    expect(report.corrections.withLesson.works + report.corrections.withoutLesson.works).toBe(0);
  });

  it("holds a lesson for its own agent only once its text reached that agent", async () => {
    const storage = await project();
    const t0 = Date.now();
    ownerMessage(storage, at(t0, -60));
    const memoryId = await lesson(storage, at(t0, -30));
    // Juno's lesson reaches Noel's session only, then Juno finishes work on apps/.
    deliver(storage, noel, memoryId, "4");
    const delivered = Date.now();
    committed(storage, {
      itemId: id(2),
      to: juno,
      commit: A1,
      given: at(delivered, 1),
      done: at(delivered, 2),
    });
    const report = await reportAgentMemory({
      project: storage,
      knowledge: storage,
      root: storage.paths.repositoryRoot,
      changedPaths: async (commits) => new Map(commits.map((commit) => [commit, ["apps/a.ts"]])),
      since: at(t0, -60),
      until: at(delivered, 60),
    });
    expect(report.corrections.withLesson.works).toBe(0);
    expect(report.corrections.withoutLesson.works).toBe(1);
    // Used is counted by the agent that received the text, not the entry's own.
    expect(report.use.byReceiver).toEqual({
      [noel.agentId]: { loaded: 0, used: 0, usedShare: null, loadedUnacknowledged: 1 },
    });
    expect(report.targets.unusedAgents.verdict).toBe("too_few");
  });

  it("names the agent whose sessions received the texts and never acknowledged, not the lesson's own", async () => {
    const storage = await project();
    const t0 = Date.now();
    ownerMessage(storage, at(t0, -60));
    const memoryId = await lesson(storage, at(t0, -30));
    // Juno's lesson reaches five of Noel's sessions; none of them acknowledges it (Bora, #1372).
    for (const session of ["4", "5", "6", "7", "8"]) deliver(storage, noel, memoryId, session);
    const report = await reportAgentMemory({
      project: storage,
      knowledge: storage,
      root: storage.paths.repositoryRoot,
      changedPaths: async () => new Map(),
      since: at(t0, -60),
      until: at(Date.now(), 60),
    });
    expect(report.targets.unusedAgents).toEqual({
      received: 1,
      agents: [{ agentId: noel.agentId, delivered: 5 }],
      verdict: "missed",
    });
  });

  it("counts no review as corrected work, also one that names no reviewed record", async () => {
    const storage = await project();
    ownerMessage(storage, "2026-12-23T00:00:00.000Z");
    const given = "2026-12-23T09:00:00.000Z";
    const done = "2026-12-23T10:00:00.000Z";
    committed(storage, { itemId: id(2), to: juno, commit: A1, given, done });
    // Orin's review was assigned without `--reviews`: only its verdict says it is one.
    for (const decide of [
      (ledger: Parameters<typeof assignWork>[0]) =>
        assignWork(ledger, {
          itemId: id(3),
          by: yuna,
          to: orin,
          parentId: id(1),
          title: "review it",
          doneWhen: "a verdict",
          after: [],
          reviews: null,
          now: given,
        }),
      (ledger: Parameters<typeof finishWork>[0]) =>
        finishWork(ledger, {
          itemId: id(3),
          by: orin,
          turnItemId: id(3),
          result: result(A1, "approve"),
          now: done,
        }),
      (ledger: Parameters<typeof returnWork>[0]) =>
        returnWork(ledger, { itemId: id(3), by: yuna }),
    ])
      expect(moveWork(storage, decide, { now: done })).toMatchObject({ ok: true });
    const report = await reportAgentMemory({
      project: storage,
      knowledge: storage,
      root: storage.paths.repositoryRoot,
      changedPaths: async (commits) => new Map(commits.map((commit) => [commit, ["apps/a.ts"]])),
      since: "2026-12-23T00:00:00.000Z",
      until: "2026-12-24T00:00:00.000Z",
    });
    expect(report.corrections.all).toEqual({ works: 1, corrected: 0, share: 0 });
  });

  it("measures the baseline window's repeated corrections for the repeated target", async () => {
    const storage = await project();
    ownerMessage(storage, "2026-12-16T00:00:00.000Z");
    // Juno is sent back twice on the same file inside the baseline window: the second repeats.
    for (const [n, commit, day] of [
      [2, A1, "16"],
      [3, B1, "17"],
    ] as const) {
      committed(storage, {
        itemId: id(n),
        to: juno,
        commit,
        given: `2026-12-${day}T09:00:00.000Z`,
        done: `2026-12-${day}T10:00:00.000Z`,
      });
      expect(
        moveWork(storage, (ledger) => returnWork(ledger, { itemId: id(n), by: yuna }), {
          now: `2026-12-${day}T11:00:00.000Z`,
        }),
      ).toMatchObject({ ok: true });
    }
    const report = await reportAgentMemory({
      project: storage,
      knowledge: storage,
      root: storage.paths.repositoryRoot,
      changedPaths: async (commits) => new Map(commits.map((commit) => [commit, ["apps/a.ts"]])),
      since: "2026-12-23T00:00:00.000Z",
      until: "2026-12-24T00:00:00.000Z",
    });
    expect(report.corrections.all.works).toBe(0);
    expect(report.baseline).toEqual({
      since: "2026-12-15T14:19:00.000Z",
      until: "2026-12-22T14:19:00.000Z",
      repeated: { corrected: 2, repeated: 1, fileShare: 0.5 },
    });
    expect(report.targets.repeated).toMatchObject({ baselineShare: 0.5, verdict: "too_few" });
  });
});
