import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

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
  grewEveryWeek,
  levelIn,
  weekOf,
  withWeek,
  type WeekHistory,
} from "../src/agent-memory-growth-weeks.js";
import { checkMemoryGrowth, growthReason } from "../src/agent-memory-growth.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import {
  MAXIMUM_PRIVATE_RECORD_BYTES,
  writePrivate,
} from "../src/instruction-capture-private-file.js";
import { readSetAsidePrivateRecords } from "../src/private-record-set-aside.js";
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
    // A dropped week of 5 bytes came before these five.
    const grew = (weeks: typeof run, peak = 5) => grewEveryWeek({ weeks, peak });
    expect(grew(run)).toBe(true);
    // With no week before the run, it is the memory first filling, not growth.
    expect(grew(run, 0)).toBe(false);
    expect(grew(run.slice(1))).toBe(false);
    expect(grew([...run.slice(0, 4), week("2026-11-30", 40)])).toBe(false);
    // A missing week breaks the run.
    expect(grew([...run.slice(0, 4), week("2026-12-07", 60)])).toBe(false);
    // A level memory that rose four weeks running but stays under its earlier peak is not growing;
    // the first growing week must pass every week before it.
    expect(grew(run, 20)).toBe(false);
    expect(grew(run, 19)).toBe(true);
  });

  it("says a memory is level only once a week that ended did not grow", () => {
    const week = (day: string, bytes: number) => ({ week: day, entries: 1, bytes });
    const grown = [
      week("2026-11-02", 10),
      week("2026-11-09", 20),
      week("2026-11-16", 30),
      week("2026-11-23", 40),
      week("2026-11-30", 50),
    ];
    const level = (weeks: typeof grown, now: string) => levelIn({ weeks, peak: 5 }, now);
    // A week just begun with the bytes the last one ended with: the weeks that ended grew.
    expect(level([...grown, week("2026-12-07", 50)], "2026-12-07")).toBe(false);
    // Growing this week too is growth, not level.
    expect(level([...grown.slice(1), week("2026-12-07", 60)], "2026-12-07")).toBe(false);
    // A week that ended without growing makes it level.
    expect(
      level([...grown.slice(1), week("2026-12-07", 50), week("2026-12-14", 50)], "2026-12-14"),
    ).toBe(true);
    // A run that ended before weeks no check sampled does not hold the memory open.
    expect(level([...grown, week("2026-12-21", 50)], "2026-12-21")).toBe(true);
    // Nothing kept before this week: nothing grew.
    expect(level([week("2026-12-07", 50)], "2026-12-07")).toBe(true);
  });

  it("keeps the peak of the weeks it drops, so a rise back to an earlier size is not growth", () => {
    const week = (day: string, bytes: number) => ({ week: day, entries: 1, bytes });
    let history: WeekHistory = { weeks: [], peak: 0 };
    const days = ["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26", "2026-11-02"];
    const sizes = [90, 80, 30, 20, 10];
    for (const [at, day] of days.entries()) history = withWeek(history, week(day, sizes[at]!));
    expect(history.peak).toBe(0);
    // A later sample of the same week replaces it, so the week's last size is the one kept.
    history = withWeek(history, week("2026-11-02", 12));
    expect(history.weeks.map((kept) => kept.bytes)).toEqual([90, 80, 30, 20, 12]);
    // Four weeks of recovery: each rises, none passes the 90 the dropped weeks held.
    for (const [day, bytes] of [
      ["2026-11-09", 30],
      ["2026-11-16", 50],
      ["2026-11-23", 70],
      ["2026-11-30", 85],
    ] as const)
      history = withWeek(history, week(day, bytes));
    // Six weeks are kept: a run, the week before it, and the week now under way.
    expect(history.peak).toBe(90);
    expect(history.weeks.map((kept) => kept.bytes)).toEqual([20, 12, 30, 50, 70, 85]);
    expect(grewEveryWeek(history)).toBe(false);
    // Memory that keeps growing passes the peak, and from then every week is a new one.
    for (const [day, bytes] of [
      ["2026-12-07", 95],
      ["2026-12-14", 100],
      ["2026-12-21", 105],
    ] as const) {
      history = withWeek(history, week(day, bytes));
      expect(grewEveryWeek(history), day).toBe(false);
    }
    history = withWeek(history, week("2026-12-28", 110));
    expect(grewEveryWeek(history)).toBe(true);
  });

  const weeks = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"];
  const lastWeek = new Date("2026-11-30T12:00:00Z");

  /**
   * Five weeks of one agent's memory growing, each checked, after a week it held the first lesson
   * alone; the last week is not checked yet.
   */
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
      if (at === 0)
        expect(
          (await checkMemoryGrowth({ root, store: storage, now: new Date("2026-10-26T12:00:00Z") }))
            .told,
        ).toEqual([]);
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
      agents: Record<string, { week: string; bytes: number }[]>;
      peaks: Record<string, number>;
      told: Record<string, string>;
      reports: Record<string, { week: string; top: Record<string, unknown>[] }>;
      unsent: Record<string, { week: string; code: string }>;
    };

  it("names an agent whose memory grew four weeks in a row in the stored notice, once a week, and opens no record without the work step", async () => {
    const storage = await project();
    const root = await grow(storage);
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [agentId],
      unsent: {},
      work: {},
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
    // The record is the work step's (agent-memory-growth-work.test.ts); the check alone opens none.
    expect(readWorkLedger(storage).records.size).toBe(0);
  });

  it("reads the peak of dropped weeks from growth.json and keeps it there, so rises under it tell nothing", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    // Four kept weeks that rose, after weeks no longer kept that held far more.
    const seed = (peaks: Record<string, number>) =>
      writePrivate(root, AGENT_MEMORY_STATE_ROOT, "growth.json", {
        schemaVersion: 1,
        agents: {
          [agentId]: weeks
            .slice(0, 4)
            .map((week, at) => ({ week, entries: 1, bytes: 10 * (at + 1) })),
        },
        peaks,
        told: {},
        reports: {},
        unsent: {},
      });
    await recordAgentMemory(storage, {
      entry: lesson("apps/area/one", "Lesson: a level memory stays under its peak.", [
        "apps/area/1.ts",
      ]),
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    await seed({ [agentId]: 1_000_000 });
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [],
      unsent: {},
      work: {},
    });
    const state = await growthState(root);
    expect(state.agents[agentId]!.map((week) => week.bytes).slice(0, 4)).toEqual([10, 20, 30, 40]);
    expect(state.agents[agentId]![4]!.bytes).toBeGreaterThan(40);
    expect(state.peaks).toEqual({ [agentId]: 1_000_000 });
    // With no week before them, the same five weeks are the memory first filling, and tell nothing.
    await seed({});
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [],
      unsent: {},
      work: {},
    });
    expect((await growthState(root)).peaks).toEqual({});
    // After a dropped week below them they are growth, so the peak's size alone kept them untold.
    await seed({ [agentId]: 5 });
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [agentId],
      unsent: {},
      work: {},
    });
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

  const writeGrowth = (root: string, state: Record<string, unknown>) =>
    writePrivate(root, AGENT_MEMORY_STATE_ROOT, "growth.json", { schemaVersion: 1, ...state });
  const sized = (bytes: readonly number[], from: string) =>
    bytes.map((size, at) => ({
      week: new Date(Date.parse(from) + at * 7 * 86_400_000).toISOString().slice(0, 10),
      entries: 1,
      bytes: size,
    }));

  it("keeps every agent's history in a growth.json over 64 KB (pli_3f687473)", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const others = Array.from(
      { length: 400 },
      (_, at) => `agt_${at.toString(16).padStart(24, "0")}`,
    );
    const held = sized([200_000, 400_000, 600_000, 800_000, 1_000_000], "2026-09-14");
    const path = resolve(root, AGENT_MEMORY_STATE_ROOT, "growth.json");
    await mkdir(dirname(path), { recursive: true });
    const text = JSON.stringify({
      schemaVersion: 1,
      agents: Object.fromEntries(others.map((other) => [other, held])),
      peaks: Object.fromEntries(others.map((other) => [other, 900_000])),
      told: {},
      reports: {},
      unsent: {},
    });
    expect(text.length).toBeGreaterThan(MAXIMUM_PRIVATE_RECORD_BYTES);
    await writeFile(path, text);
    await checkMemoryGrowth({ root, store: storage, now: lastWeek });
    const state = await growthState(root);
    expect(Object.keys(state.peaks)).toHaveLength(others.length);
    for (const other of others) expect(state.peaks[other]).toBeGreaterThanOrEqual(900_000);
    expect(await readSetAsidePrivateRecords(root, new Date())).toEqual([]);
  });

  it("keeps a growth.json that is not JSON aside, whole, instead of writing over it", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const path = resolve(root, AGENT_MEMORY_STATE_ROOT, "growth.json");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{"schemaVersion":1,"agents":{');
    await checkMemoryGrowth({ root, store: storage, now: lastWeek });
    const records = await readSetAsidePrivateRecords(root, new Date());
    expect(records).toEqual([
      expect.objectContaining({ path: `${AGENT_MEMORY_STATE_ROOT}/growth.json`, reason: "json" }),
    ]);
    expect(await readFile(resolve(root, records[0]!.keptAt), "utf8")).toBe(
      '{"schemaVersion":1,"agents":{',
    );
  });

  it("keeps an agent's weeks and peak through a week with no live memory (Orin, S4)", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await writeGrowth(root, {
      agents: { [agentId]: sized([200_000, 400_000, 600_000, 800_000, 1_000_000], "2026-09-14") },
      peaks: { [agentId]: 900_000 },
    });
    // A week with no live entry is a week of 0 bytes, not the end of the agent's history.
    expect(
      await checkMemoryGrowth({ root, store: storage, now: new Date("2026-10-19T12:00:00Z") }),
    ).toEqual({ told: [], unsent: {}, work: {} });
    const emptied = await growthState(root);
    expect(emptied.agents[agentId]!.at(-1)).toEqual({ week: "2026-10-19", entries: 0, bytes: 0 });
    expect(emptied.peaks[agentId]).toBe(900_000);
    // Six weeks of refilling, every week above the last, stay far under the earlier weeks.
    for (const [at, day] of ["2026-10-26", ...weeks].entries()) {
      await recordAgentMemory(storage, {
        entry: lesson(`apps/refill/topic-${at}`, `Refill ${at}: ${"y".repeat(80 * (at + 1))}`, [
          `apps/refill/${at}.ts`,
        ]),
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      expect(
        await checkMemoryGrowth({ root, store: storage, now: new Date(`${day}T12:00:00Z`) }),
      ).toEqual({ told: [], unsent: {}, work: {} });
    }
    expect((await growthState(root)).peaks[agentId]).toBe(1_000_000);
    expect(await readEffectNotices(root)).toEqual([]);
  });

  it("keeps only the peak of an agent whose kept weeks all held nothing", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await writeGrowth(root, {
      agents: {
        [agentId]: sized([0, 0, 0, 0, 0], "2026-10-20").map((week) => ({ ...week, entries: 0 })),
      },
      peaks: { [agentId]: 5_000 },
      reports: { [agentId]: { week: "2026-10-13", top: [] } },
    });
    await checkMemoryGrowth({ root, store: storage, now: lastWeek });
    const state = await growthState(root);
    expect(state.agents).toEqual({});
    expect(state.peaks).toEqual({ [agentId]: 5_000 });
    // A report is kept only while the agent has live memory it speaks of.
    expect(state.reports).toEqual({});
    // The peak alone carries the agent on, week after week, until it has live memory again.
    await checkMemoryGrowth({ root, store: storage, now: new Date("2026-12-07T12:00:00Z") });
    expect(await growthState(root)).toMatchObject({ agents: {}, peaks: { [agentId]: 5_000 } });
  });

  // Five weeks that rose after a dropped week of 5 bytes: read as kept, they name a growing agent.
  const rising = (
    change: (week: Record<string, unknown>) => Record<string, unknown> = (week) => week,
  ) =>
    sized([10, 20, 30, 40, 50], "2026-10-26").map((week, at) => (at === 2 ? change(week) : week));

  it.each([
    ["a peak that is not a number", { [agentId]: "x" }, rising()],
    ["a negative peak", { [agentId]: -1 }, rising()],
    [
      "a week whose bytes are not a number",
      { [agentId]: 5 },
      rising((week) => ({ ...week, bytes: "x" })),
    ],
    // Orin's #1400 R4, R7, and R8: each guard of a kept week, removed alone, left every test green.
    ["weeks that are not a list", { [agentId]: 5 }, rising()[0]],
    [
      "a week not named by its date",
      { [agentId]: 5 },
      rising((week) => ({ ...week, week: "week 3" })),
    ],
    [
      "a week whose entries are not a count",
      { [agentId]: 5 },
      rising((week) => ({ ...week, entries: -1 })),
    ],
  ])("reads %s as an unknown history, judged as a new agent's", async (_, peaks, weeks) => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await writeGrowth(root, { agents: { [agentId]: weeks }, peaks });
    await recordAgentMemory(storage, {
      entry: lesson("apps/area/one", `One: ${"z".repeat(400)}`, ["apps/area/one.ts"]),
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    // A value that is not a byte count passed every comparison and named a growing agent.
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [],
      unsent: {},
      work: {},
    });
    const state = await growthState(root);
    expect(state.agents[agentId]).toEqual([
      expect.objectContaining({ week: "2026-11-30", entries: 1 }),
    ]);
    expect(state.peaks).toEqual({});
  });

  it("leaves a week untold when its notice was not kept, and tells it on the next check", async () => {
    const storage = await project();
    const root = await grow(storage);
    vi.mocked(recordEffectNotice).mockRejectedValueOnce(new Error("disk full"));
    expect(await checkMemoryGrowth({ root, store: storage, now: lastWeek })).toEqual({
      told: [],
      unsent: { [agentId]: "notice_write_failed: disk full" },
      work: {},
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
    ).toEqual({ told: [], unsent: { [agentId]: "notice_not_kept" }, work: {} });
    expect((await growthState(root)).unsent).toEqual({
      [agentId]: { week: "2026-11-30", code: "notice_not_kept" },
    });
    // The next anchor step, the same week: the notice is written and the week told once.
    expect(
      await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T12:10:00Z") }),
    ).toEqual({ told: [agentId], unsent: {}, work: {} });
    expect((await growthState(root)).unsent).toEqual({});
    expect(
      (await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T12:20:00Z") }))
        .told,
    ).toEqual([]);
    expect(await readEffectNotices(root)).toHaveLength(1);
  });

  it("gives the work step only growth the journal holds, and keeps its outcome in growth.json", async () => {
    const storage = await project();
    const root = await grow(storage);
    const work = vi.fn(async () => ({ [agentId]: { status: "opened", itemId: "pli_x" } }));
    vi.mocked(recordEffectNotice).mockRejectedValueOnce(new Error("disk full"));
    await checkMemoryGrowth({ root, store: storage, now: lastWeek, work });
    // Untold growth opens no work: it waits for its notice.
    expect(work).toHaveBeenLastCalledWith({ week: "2026-11-30", growing: [], level: [] });
    const told = await checkMemoryGrowth({
      root,
      store: storage,
      now: new Date("2026-11-30T12:10:00Z"),
      work,
    });
    expect(work).toHaveBeenLastCalledWith({ week: "2026-11-30", growing: [agentId], level: [] });
    expect(told.work).toEqual({ [agentId]: { status: "opened", itemId: "pli_x" } });
    expect((await growthState(root)) as unknown).toMatchObject({
      work: { [agentId]: { status: "opened", itemId: "pli_x" } },
    });
    // A told week checked again still reaches the step, which keeps its record open.
    await checkMemoryGrowth({ root, store: storage, now: new Date("2026-11-30T12:20:00Z"), work });
    expect(work).toHaveBeenLastCalledWith({ week: "2026-11-30", growing: [agentId], level: [] });
    // The next week begins with the bytes the last one ended with. It has not grown yet, but the
    // weeks that ended did, so it is neither growth nor level, and the record stays open.
    await checkMemoryGrowth({ root, store: storage, now: new Date("2026-12-07T00:30:00Z"), work });
    expect(work).toHaveBeenLastCalledWith({ week: "2026-12-07", growing: [], level: [] });
    // Once that week has ended without growing, the memory is level, and the step closes it.
    await checkMemoryGrowth({ root, store: storage, now: new Date("2026-12-14T00:30:00Z"), work });
    expect(work).toHaveBeenLastCalledWith({ week: "2026-12-14", growing: [], level: [agentId] });
  });
});
