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
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkMemoryGrowth, grewEveryWeek, weekOf } from "../src/agent-memory-growth.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import { readWorkLedger } from "../src/work-record-store.js";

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

  it("names an agent whose memory grew four weeks in a row in the notice, once a week, and opens no record", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const weeks = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"];
    vi.mocked(recordEffectNotice).mockClear();
    for (const [at, day] of weeks.entries()) {
      await recordAgentMemory(storage, {
        entry: lesson(`area/topic-${at}`, `Lesson ${at}: ${"x".repeat(80 * (at + 1))}`, [
          `apps/area/${at}.ts`,
        ]),
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      const told = (
        await checkMemoryGrowth({ root, store: storage, now: new Date(`${day}T12:00:00Z`) })
      ).told;
      expect(told).toEqual(at === weeks.length - 1 ? [agentId] : []);
    }
    // The same week checked again tells nothing more.
    expect(
      (await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T18:00:00Z") }))
        .told,
    ).toEqual([]);
    const notices = vi.mocked(recordEffectNotice).mock.calls.map(([, notice]) => notice);
    expect(notices).toEqual([
      expect.objectContaining({
        effect: "agent_memory_growing",
        targets: [agentId],
        reason: expect.stringMatching(/grew 4 weeks in a row .*area\/topic-4 \(1 KB\): /u),
      }),
    ]);
    // No work record is opened in this release: the readers of a Lervo-requested record ship first.
    expect(readWorkLedger(storage).records.size).toBe(0);
  });
});
