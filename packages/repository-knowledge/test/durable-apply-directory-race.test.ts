import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyWorkstreamStartPlan, createWorkstreamStartPlan } from "../src/index.js";

/** What another writer makes right after the directory was seen missing, once. */
const other = vi.hoisted(() => ({ path: "", make: async (_path: string) => {} }));

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const lstat = async (path: string) => {
    try {
      return await real.lstat(path);
    } catch (error) {
      if (path === other.path) {
        other.path = "";
        await other.make(path);
      }
      throw error;
    }
  };
  return { ...real, lstat };
});

const roots: string[] = [];
afterEach(async () => {
  other.path = "";
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startBeside(make: (path: string) => Promise<void>): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-durable-race-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_durablerace" }));
  const now = new Date("2026-12-22T00:00:00.000Z");
  const plan = await createWorkstreamStartPlan({
    repositoryRoot: root,
    projectId: "prj_durablerace",
    draft: {
      schemaVersion: 1,
      title: "Start",
      objective: "Start beside another writer.",
      status: "active",
      blockers: [],
      nextActions: [],
      references: [],
      pendingApprovals: [],
      pendingDecisions: [],
    },
    bookkeeping: { recordedAt: now.toISOString(), repositoryHead: null },
  });
  expect(plan.blockers).toEqual([]);
  const state = resolve(root, ".lervo/state");
  await rm(state, { recursive: true, force: true });
  Object.assign(other, { path: state, make });
  await applyWorkstreamStartPlan({ plan, now, actor: "user", recordApplied: () => undefined });
  expect(other.path).toBe("");
  return root;
}

describe("a workstream start while another writer makes the state directory", () => {
  it("goes on in the directory the other writer made", async () => {
    const { mkdir } = await import("node:fs/promises");
    const root = await startBeside(async (path) => void (await mkdir(path)));
    const current = await readFile(resolve(root, ".lervo/state/workstreams/current.json"), "utf8");
    expect(current).toContain("Start beside another writer.");
  });

  it("refuses a link the other writer put there", async () => {
    await expect(startBeside((path) => symlink(tmpdir(), path))).rejects.toMatchObject({
      code: "knowledge_source_unsafe",
    });
  });
});
