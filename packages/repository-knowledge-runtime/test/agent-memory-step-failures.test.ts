import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkAgentMemoryAnchors } from "../src/agent-memory-anchor-cycle.js";
import { cacheAgentMemoryAnchorStates } from "../src/agent-memory-anchors.js";
import { checkMemoryGrowth } from "../src/agent-memory-growth.js";
import { scanGonePaths } from "../src/agent-memory-paths-gone.js";
import { scanRevertedResults } from "../src/agent-memory-reverts.js";
import {
  readAgentMemoryStepFailures,
  runAgentMemoryStep,
} from "../src/agent-memory-step-failures.js";
import { scanUnusedMemory } from "../src/agent-memory-unused.js";

vi.mock("../src/agent-memory-reverts.js", () => ({ scanRevertedResults: vi.fn() }));
vi.mock("../src/agent-memory-paths-gone.js", () => ({ scanGonePaths: vi.fn() }));
vi.mock("../src/agent-memory-unused.js", () => ({ scanUnusedMemory: vi.fn() }));
vi.mock("../src/agent-memory-growth.js", () => ({ checkMemoryGrowth: vi.fn() }));
vi.mock("../src/agent-memory-store.js", () => ({
  readAgentMemory: vi.fn(async () => ({ entries: [] })),
}));
// One anchor stands for the entries' anchors; the checker answers without probes.
vi.mock("../src/agent-memory-anchors.js", () => ({
  residentAnchors: vi.fn(() => [{ kind: "tag", tag: "v1.0.0" }]),
  cacheAgentMemoryAnchorStates: vi.fn(async () => undefined),
}));
vi.mock("@lervo/repository-knowledge", async (actual) => ({
  ...(await actual<typeof import("@lervo/repository-knowledge")>()),
  createAnchorChecker: () => async () => [],
}));

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function checkout() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-steps-"));
  roots.push(root);
  return root;
}

/** Each step's outcome is kept in these tests; one that is not fails the test. */
const unkept = (step: string, why: string) => {
  throw new Error(`${step} was not kept: ${why}`);
};

const stepsFile = (root: string) => resolve(root, ".lervo/state/knowledge/agent-memory/steps.json");
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 8, 9, minutes));

describe("runAgentMemoryStep", () => {
  it("keeps a failure until the step succeeds, counting each failed run from the first", async () => {
    const root = await checkout();
    const fail = () => Promise.reject(new Error("store unreadable"));
    expect(await runAgentMemoryStep({ root, unkept, step: "unused", now: at(0), run: fail })).toBe(
      undefined,
    );
    await runAgentMemoryStep({ root, unkept, step: "unused", now: at(10), run: fail });
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      {
        step: "unused",
        code: "store unreadable",
        firstAt: at(0).toISOString(),
        lastAt: at(10).toISOString(),
        failures: 2,
      },
    ]);
    expect(
      await runAgentMemoryStep({ root, unkept, step: "unused", now: at(20), run: async () => 3 }),
    ).toBe(3);
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
  });

  it("fails a step whose result names a failure, and keeps other steps' records apart", async () => {
    const root = await checkout();
    await runAgentMemoryStep({
      root,
      unkept,
      step: "reverts",
      now: at(0),
      run: async () => ({ status: "git_failed" }),
      failed: ({ status }) => (status === "git_failed" ? status : null),
    });
    await runAgentMemoryStep({
      root,
      unkept,
      step: "growth",
      now: at(1),
      run: () => Promise.reject(new Error("x".repeat(300))),
    });
    const failures = await readAgentMemoryStepFailures(root);
    expect(failures.map(({ step, code }) => [step, code.length])).toEqual([
      ["reverts", "git_failed".length],
      ["growth", 200],
    ]);
    // The file keeps the cut code, so a long message never makes the record too large to read.
    const kept = JSON.parse(await readFile(stepsFile(root), "utf8")) as {
      steps: Record<string, { code: string }>;
    };
    expect(kept.steps.growth!.code).toBe("x".repeat(200));
    await runAgentMemoryStep({ root, unkept, step: "reverts", now: at(2), run: async () => null });
    expect((await readAgentMemoryStepFailures(root)).map(({ step }) => step)).toEqual(["growth"]);
  });

  it("writes nothing while every step succeeds", async () => {
    const root = await checkout();
    await runAgentMemoryStep({
      root,
      unkept,
      step: "anchors",
      now: at(0),
      run: async () => undefined,
    });
    await expect(stat(stepsFile(root))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reads past a record it does not know", async () => {
    const root = await checkout();
    await runAgentMemoryStep({
      root,
      unkept,
      step: "rise",
      now: at(0),
      run: () => Promise.reject(new Error("no roles")),
    });
    const kept = JSON.parse(await readFile(stepsFile(root), "utf8")) as {
      steps: Record<string, unknown>;
    };
    await writeFile(
      stepsFile(root),
      JSON.stringify({
        steps: {
          ...kept.steps,
          other: kept.steps.rise,
          unused: { code: "x", firstAt: "a", lastAt: "b", failures: 0 },
          growth: { code: 1, firstAt: "a", lastAt: "b", failures: 1 },
        },
      }),
    );
    expect((await readAgentMemoryStepFailures(root)).map(({ step }) => step)).toEqual(["rise"]);
  });
});

/** A step record that does not read, and a file where it would be moved: it can be neither kept nor replaced. */
async function holdStepsRecord(root: string) {
  const state = resolve(root, ".lervo/state/knowledge");
  await mkdir(resolve(state, "agent-memory"), { recursive: true });
  await writeFile(resolve(state, "agent-memory/steps.json"), "{");
  await writeFile(resolve(state, "set-aside"), "");
}

describe("an outcome its record cannot keep", () => {
  it("is told with the step's own failure or success, and the step's answer stands", async () => {
    const root = await checkout();
    await holdStepsRecord(root);
    const told: [string, string][] = [];
    const tell = (step: string, why: string) => void told.push([step, why]);
    const step = { root, step: "unused", now: at(0), unkept: tell } as const;
    const fail = () => Promise.reject(new Error("store unreadable"));
    expect(await runAgentMemoryStep({ ...step, run: fail })).toBeUndefined();
    expect(await runAgentMemoryStep({ ...step, run: async () => 3 })).toBe(3);
    expect(told).toEqual([
      ["unused", expect.stringMatching(/\(step store unreadable\)$/u)],
      ["unused", expect.stringMatching(/\(step succeeded\)$/u)],
    ]);
  });
});

describe("checkAgentMemoryAnchors", () => {
  const store = {} as KnowledgeStoreStorage;
  const storage = {} as ProjectStorage;
  const check = (root: string, now: Date) =>
    checkAgentMemoryAnchors({ root, store, storage, readPlanLedger: vi.fn(), now, unkept });
  const quiet = { status: "unchanged", dormant: 0, woken: 0 } as const;

  beforeEach(() => {
    vi.mocked(scanRevertedResults).mockReset().mockResolvedValue(quiet);
    vi.mocked(scanGonePaths).mockReset().mockResolvedValue(quiet);
    vi.mocked(scanUnusedMemory).mockReset().mockResolvedValue({ dormant: 0 });
    vi.mocked(checkMemoryGrowth).mockReset().mockResolvedValue({ told: [], unsent: {}, work: {} });
    vi.mocked(cacheAgentMemoryAnchorStates).mockClear();
  });

  it("records a count that throws where it is seen, still checks the anchors, and runs the count again next check", async () => {
    const root = await checkout();
    vi.mocked(scanUnusedMemory).mockRejectedValueOnce(new Error("sessions unreadable"));
    await check(root, at(0));
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "unused", code: "sessions unreadable", failures: 1 }),
    ]);
    expect(checkMemoryGrowth).toHaveBeenCalledTimes(1);
    expect(cacheAgentMemoryAnchorStates).toHaveBeenCalledTimes(1);
    // Within ten minutes nothing runs; the next check runs the count again and clears its record.
    await check(root, at(5));
    expect(scanUnusedMemory).toHaveBeenCalledTimes(1);
    await check(root, at(10));
    expect(scanUnusedMemory).toHaveBeenCalledTimes(2);
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
  });

  it("records a growth check that throws or whose work failed, and the scans that said they failed", async () => {
    const root = await checkout();
    vi.mocked(scanRevertedResults).mockResolvedValueOnce({ ...quiet, status: "failed" });
    vi.mocked(scanGonePaths).mockResolvedValueOnce({ ...quiet, status: "git_failed" });
    vi.mocked(checkMemoryGrowth).mockRejectedValueOnce(new Error("growth.json unwritable"));
    await check(root, at(0));
    expect((await readAgentMemoryStepFailures(root)).map(({ step, code }) => [step, code])).toEqual(
      [
        ["reverts", "failed"],
        ["paths_gone", "git_failed"],
        ["growth", "growth.json unwritable"],
      ],
    );
    expect(cacheAgentMemoryAnchorStates).toHaveBeenCalledTimes(1);
    vi.mocked(checkMemoryGrowth).mockResolvedValueOnce({
      told: [],
      unsent: {},
      work: {
        agt_a: { status: "opened", itemId: "pli_a" },
        agt_b: { status: "maintainer_unknown", code: "git_log_failed" },
      },
    });
    await check(root, at(10));
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({
        step: "growth",
        code: "agt_b: maintainer_unknown git_log_failed",
        firstAt: at(0).toISOString(),
        failures: 2,
      }),
    ]);
  });

  it("records a growth notice the journal did not keep, and work whose move failed", async () => {
    const root = await checkout();
    // A notice not kept opens no work: unsent is the only place this failure is said.
    vi.mocked(checkMemoryGrowth).mockResolvedValueOnce({
      told: [],
      unsent: { agt_a: "notice_write_failed: disk full" },
      work: {},
    });
    await check(root, at(0));
    expect((await readAgentMemoryStepFailures(root)).map(({ step, code }) => [step, code])).toEqual(
      [["growth", "agt_a: notice_write_failed: disk full"]],
    );
    vi.mocked(checkMemoryGrowth).mockResolvedValueOnce({
      told: ["agt_a"],
      unsent: {},
      work: { agt_a: { status: "failed", code: "work_ended" } },
    });
    await check(root, at(10));
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "growth", code: "agt_a: failed work_ended", failures: 2 }),
    ]);
    // Work that is open, or found nobody to ask, is no failure of the step.
    vi.mocked(checkMemoryGrowth).mockResolvedValueOnce({
      told: ["agt_a"],
      unsent: {},
      work: { agt_a: { status: "open", itemId: "pli_a" }, agt_b: { status: "no_maintainer" } },
    });
    await check(root, at(20));
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
  });

  it("records an anchor check that throws", async () => {
    const root = await checkout();
    vi.mocked(cacheAgentMemoryAnchorStates).mockRejectedValueOnce(new Error("cache unwritable"));
    await check(root, at(0));
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "anchors", code: "cache unwritable" }),
    ]);
  });

  it("tells every step whose outcome its record cannot keep", async () => {
    const root = await checkout();
    await holdStepsRecord(root);
    const told: string[] = [];
    await checkAgentMemoryAnchors({
      root,
      store,
      storage,
      readPlanLedger: vi.fn(),
      now: at(0),
      unkept: (step) => void told.push(step),
    });
    expect(told).toEqual(["reverts", "paths_gone", "unused", "growth", "anchors"]);
  });
});
