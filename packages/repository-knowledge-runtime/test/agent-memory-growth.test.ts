import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  EFFECT_NOTICE_REASON_LENGTH,
  loadProjectManifest,
  readEffectNotices,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_MEMORY_STATE_ROOT } from "../src/agent-memory-git.js";
import {
  checkMemoryGrowth,
  grewEveryWeek,
  growthReason,
  weekOf,
} from "../src/agent-memory-growth.js";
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

  const weeks = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"];
  const lastWeek = new Date("2026-11-30T12:00:00Z");

  /** Five weeks of one agent's memory growing, each checked; the last week is not checked yet. */
  async function grow(storage: ProjectStorage) {
    const root = storage.paths.repositoryRoot;
    for (const [at, day] of weeks.entries()) {
      await recordAgentMemory(storage, {
        entry: lesson(
          `apps/area/a-long-subject-for-topic-number-${at}`,
          `Lesson ${at}: ${"x".repeat(80 * (at + 1))}`,
          [`apps/area/${at}.ts`],
        ),
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      if (at < weeks.length - 1)
        expect(
          (await checkMemoryGrowth({ root, store: storage, now: new Date(`${day}T12:00:00Z`) }))
            .told,
        ).toEqual([]);
    }
    return root;
  }

  const growthState = async (root: string) =>
    JSON.parse(await readFile(resolve(root, AGENT_MEMORY_STATE_ROOT, "growth.json"), "utf8")) as {
      told: Record<string, string>;
      reports: Record<string, { week: string; top: Record<string, unknown>[] }>;
      unsent: Record<string, { week: string; code: string }>;
    };

  it("names an agent whose memory grew four weeks in a row in the stored notice, once a week, and opens no record", async () => {
    const storage = await project();
    const root = await grow(storage);
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [agentId],
      unsent: [],
    });
    // The same week checked again tells nothing more.
    expect(
      (await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T18:00:00Z") }))
        .told,
    ).toEqual([]);
    // Read back what the journal kept, not what was handed to it: the reason fits uncut.
    const notices = (await readEffectNotices(root)).filter(
      (notice) => notice.effect === "agent_memory_growing",
    );
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice!.targets).toEqual([agentId]);
    expect(notice!.reason).toMatch(/memory grew 4 weeks running: 5 entries/u);
    expect(notice!.reason.length).toBeLessThanOrEqual(EFFECT_NOTICE_REASON_LENGTH);
    // Whole subjects only, largest first; the one with no room is counted, never cut.
    for (const at of [4, 3])
      expect(notice!.reason).toContain(
        `apps/area/a-long-subject-for-topic-number-${at} (1 KB): 4 near, unsuperseded, paths held, 0/10 unused`,
      );
    expect(notice!.reason).not.toContain("topic-number-2");
    expect(notice!.reason).toMatch(/ \| 1 more in growth\.json$/u);
    // growth.json keeps all three largest subjects with every reason in full.
    const state = await growthState(root);
    expect(state.told).toEqual({ [agentId]: "2026-11-30" });
    expect(state.unsent).toEqual({});
    expect(state.reports[agentId]!.top).toEqual(
      [4, 3, 2].map((at) =>
        expect.objectContaining({
          subject: `apps/area/a-long-subject-for-topic-number-${at}`,
          merged:
            "4 other live subjects share its directories, so lessons there were kept under other subjects",
          superseded: "no later entry names it with --supersedes",
          retired:
            "the base branch still holds its paths, and its text reached 0 of 10 sessions without use",
        }),
      ),
    );
    // No work record is opened in this release: the readers of a Lervo-requested record ship first.
    expect(readWorkLedger(storage).records.size).toBe(0);
  });

  it("names whole subjects only, and counts the ones the notice has no room for", () => {
    const subject = (at: number) => ({
      subject: `${"s".repeat(120)}-${at}`,
      bytes: 2048,
      merged: "",
      superseded: "",
      retired: "",
      brief: "0 near, unsuperseded, paths held, 0/10 unused",
    });
    const reason = growthReason({
      agentId,
      weeks: [{ week: "2026-11-30", entries: 9, bytes: 9000 }],
      top: [subject(1), subject(2), subject(3)],
    });
    expect(reason.length).toBeLessThanOrEqual(EFFECT_NOTICE_REASON_LENGTH);
    expect(reason).toMatch(
      /-1 \(2 KB\): 0 near, unsuperseded, paths held, 0\/10 unused \| 2 more in growth\.json$/u,
    );
  });

  it("leaves a week untold when its notice was not kept, and tells it on the next check", async () => {
    const storage = await project();
    const root = await grow(storage);
    vi.mocked(recordEffectNotice).mockRejectedValueOnce(new Error("disk full"));
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [],
      unsent: [agentId],
    });
    const state = await growthState(root);
    expect(state.told).toEqual({});
    expect(state.unsent).toEqual({
      [agentId]: { week: "2026-11-30", code: "notice_write_failed: disk full" },
    });
    expect(await readEffectNotices(root)).toEqual([]);
    // A write that returned but left nothing, as when a concurrent writer replaced the journal.
    vi.mocked(recordEffectNotice).mockResolvedValueOnce(undefined);
    expect(
      await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T12:05:00Z") }),
    ).toEqual({ told: [], unsent: [agentId] });
    expect((await growthState(root)).unsent).toEqual({
      [agentId]: { week: "2026-11-30", code: "notice_not_kept" },
    });
    // The next anchor step, the same week: the notice is written and the week told once.
    expect(
      await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T12:10:00Z") }),
    ).toEqual({ told: [agentId], unsent: [] });
    expect((await growthState(root)).unsent).toEqual({});
    expect(
      (await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T12:20:00Z") }))
        .told,
    ).toEqual([]);
    expect(await readEffectNotices(root)).toHaveLength(1);
  });
});
