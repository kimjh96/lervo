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
  lervoOpensWork,
  retireParty,
  type AgentMemoryEntry,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkMemoryGrowth,
  grewEveryWeek,
  growthRecordLines,
  weekOf,
} from "../src/agent-memory-growth.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import { moveWork, readWorkLedger } from "../src/work-record-store.js";

// The after-the-fact notice, counted: work that cannot be opened is said there.
vi.mock("@lervo/project", async (original) => {
  const actual = await original<typeof import("@lervo/project")>();
  return { ...actual, recordEffectNotice: vi.fn(actual.recordEffectNotice) };
});
const { recordEffectNotice } = await import("@lervo/project");

// ADR-0726 decision 4 as amended (pli_71aee5ca): growth opens work, not only an alarm.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const workspaceId = `wsp_${"b".repeat(24)}`;

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-growth-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_growth1" }));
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

const lesson = (subject: string, text: string, paths: string[] = []): AgentMemoryEntry => ({
  schemaVersion: 1,
  agentId,
  workspaceId,
  subject,
  kind: "decision",
  text,
  scope: { paths, actions: [] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: "2026-11-02T10:00:00.000Z",
});

describe("memory that keeps growing opens work (ADR-0726 decision 4)", () => {
  it("counts weeks from Monday, and a run only of back-to-back growing weeks", () => {
    expect(weekOf(new Date("2026-12-06T10:00:00Z"))).toBe("2026-11-30");
    expect(weekOf(new Date("2026-11-30T00:00:00Z"))).toBe("2026-11-30");
    const week = (day: string, bytes: number) => ({ week: day, entries: 1, bytes });
    const run = [
      week("2026-11-02", 10),
      week("2026-11-09", 20),
      week("2026-11-16", 30),
      week("2026-11-23", 40),
      week("2026-11-30", 50),
    ];
    expect(grewEveryWeek(run)).toBe(true);
    expect(grewEveryWeek(run.slice(1))).toBe(false);
    expect(grewEveryWeek([...run.slice(0, 4), week("2026-11-30", 40)])).toBe(false);
    // A missing week breaks the run.
    expect(grewEveryWeek([...run.slice(0, 4), week("2026-12-07", 60)])).toBe(false);
  });

  it("keeps the record's lines to one line of 240 characters, naming the agent and its subjects", () => {
    const lines = growthRecordLines({
      agentId,
      weeks: [{ week: "2026-11-30", entries: 80, bytes: 70_000 }],
      top: [
        {
          subject: "apps/cli/src",
          bytes: 9_000,
          merged: "3 other live subjects share its directories".repeat(5),
          superseded: "no later entry names it with --supersedes",
          retired: "the base branch still holds its paths",
        },
      ],
    });
    expect(lines.title).toContain(agentId);
    expect(lines.title).toContain("apps/cli/src (9 KB)");
    for (const line of [lines.title, lines.doneWhen]) {
      expect([...line].length).toBeLessThanOrEqual(240);
      expect(line).not.toMatch(/[\r\n]/u);
    }
  });

  it("opens one record for an agent whose memory grew four weeks in a row, and no other while it is open", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const weeks = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"];
    let item: string[] = [];
    for (const [at, day] of weeks.entries()) {
      await recordAgentMemory(storage, {
        entry: lesson(`area/topic-${at}`, `Lesson ${at}: ${"x".repeat(80 * (at + 1))}`, [
          `apps/area/${at}.ts`,
        ]),
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      item = (
        await checkMemoryGrowth({
          root,
          store: storage,
          storage,
          now: new Date(`${day}T12:00:00Z`),
        })
      ).opened;
      expect(item).toHaveLength(at === weeks.length - 1 ? 1 : 0);
    }
    const record = readWorkLedger(storage).records.get(item[0]!)!;
    expect(record).toMatchObject({
      state: "open",
      requester: { kind: "owner" },
      worker: { kind: "agent", agentId, workspaceId },
    });
    expect(record.title).toContain("grew 4 weeks in a row");
    expect(record.title).toContain("area/topic-4");
    expect(record.doneWhen).toContain("neither merged, was superseded, nor retired");
    // Growing on while that record is open opens no second one.
    await recordAgentMemory(storage, {
      entry: lesson("area/topic-5", `Lesson 5: ${"x".repeat(500)}`),
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    expect(
      (
        await checkMemoryGrowth({
          root,
          store: storage,
          storage,
          now: new Date("2026-12-07T12:00:00Z"),
        })
      ).opened,
    ).toEqual([]);
  });

  /** Five weeks of growing memory, each checked; what the last check opened. */
  async function growFiveWeeks(storage: ProjectStorage, workspace: string | null = workspaceId) {
    const root = storage.paths.repositoryRoot;
    const weeks = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"];
    let last: string[] = [];
    for (const [at, day] of weeks.entries()) {
      await recordAgentMemory(storage, {
        entry: {
          ...lesson(`area/topic-${at}`, `Lesson ${at}: ${"x".repeat(80 * (at + 1))}`),
          workspaceId: workspace,
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      last = (
        await checkMemoryGrowth({
          root,
          store: storage,
          storage,
          now: new Date(`${day}T12:00:00Z`),
        })
      ).opened;
    }
    return last;
  }

  it("passes over a conversation that is gone for one that lives, and says when none does (Bora, #1279)", async () => {
    const storage = await project();
    const gone: WorkAgent = { kind: "agent", agentId, workspaceId: `wsp_${"c".repeat(24)}` };
    const now = "2026-11-01T10:00:00.000Z";
    // The agent's last work was in a conversation that was then removed.
    moveWork(
      storage,
      (ledger) =>
        lervoOpensWork(ledger, {
          itemId: `pli_${"9".repeat(24)}`,
          worker: gone,
          title: "Earlier work",
          doneWhen: "Done",
          now,
        }),
      { now },
    );
    const lead: WorkAgent = { kind: "agent", agentId: `agt_${"d".repeat(24)}`, workspaceId };
    moveWork(storage, (ledger) => retireParty(ledger, { party: gone, lead }), { now });
    const [itemId] = await growFiveWeeks(storage);
    expect(readWorkLedger(storage).records.get(itemId!)?.worker).toEqual({
      kind: "agent",
      agentId,
      workspaceId,
    });
  });

  it("says in the notice that no record could be opened when the agent has no live conversation", async () => {
    const storage = await project();
    vi.mocked(recordEffectNotice).mockClear();
    expect(await growFiveWeeks(storage, null)).toEqual([]);
    expect(vi.mocked(recordEffectNotice).mock.calls.map(([, notice]) => notice)).toEqual([
      expect.objectContaining({
        effect: "agent_memory_growing",
        reason: expect.stringContaining("no work record could be opened (no_live_conversation)"),
      }),
    ]);
  });
});
